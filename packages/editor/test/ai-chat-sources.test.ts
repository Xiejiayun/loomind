import { describe, expect, it } from "vitest";
import type { AiExecutionStep } from "@loomind/ai";
import { collectSearchImages, collectSearchSources, filterVisibleExecutionSteps } from "../src/chrome/ai-search-sources.js";
import { getEditorMessages } from "../src/i18n.js";

describe("collectSearchSources", () => {
  it("extracts deduplicated, safe search references with fallback domains, imageUrl and sourceType", () => {
    const steps: AiExecutionStep[] = [
      { id: "analyze", phase: "analyze", title: "Analyzed", status: "done" },
      {
        id: "web-search",
        phase: "search",
        title: "Found 3 web sources",
        status: "done",
        sources: [
          {
            title: "Cloudflare D1 Docs",
            url: "https://developers.cloudflare.com/d1/",
            domain: "developers.cloudflare.com",
            sourceType: "official",
            imageUrl: "https://developers.cloudflare.com/assets/d1-arch.png",
          },
          { title: "Duplicate D1 Docs", url: "https://developers.cloudflare.com/d1/", domain: "developers.cloudflare.com", sourceType: "official" },
          {
            title: "React Reference",
            url: "https://www.react.dev/reference/react",
            imageUrl: "https://127.0.0.1/ssrf.png",
          },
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
        imageUrl: "https://developers.cloudflare.com/assets/d1-arch.png",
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

describe("collectSearchImages", () => {
  it("collects deduplicated safe HTTPS images from both step.images and step.sources while filtering private/unsafe URLs", () => {
    const steps: AiExecutionStep[] = [
      {
        id: "web-search",
        phase: "search",
        title: "Search completed",
        status: "done",
        images: [
          {
            imageUrl: "https://images-assets.nasa.gov/image/PIA12345/PIA12345~medium.jpg",
            sourceUrl: "https://www.nasa.gov/mars/",
            title: "Mars Rover",
            domain: "images-assets.nasa.gov",
          },
          {
            imageUrl: "https://images-assets.nasa.gov/image/PIA12346/PIA12346~medium.jpg",
            sourceUrl: "https://www.nasa.gov/mars/",
            title: "Mars Horizon",
          },
          {
            imageUrl: "http://example.com/insecure.jpg",
            sourceUrl: "https://example.com/",
          },
          {
            imageUrl: "https://127.0.0.1/private.png",
          },
        ],
        sources: [
          {
            title: "NASA Mars",
            url: "https://www.nasa.gov/mars/",
            domain: "nasa.gov",
            imageUrl: "https://images-assets.nasa.gov/image/PIA12345/PIA12345~medium.jpg",
          },
          {
            title: "ESA Mars",
            url: "https://www.esa.int/mars",
            domain: "esa.int",
            imageUrl: "https://www.esa.int/var/esa/storage/images/mars.jpg",
          },
        ],
      },
    ];

    expect(collectSearchImages(steps)).toEqual([
      {
        imageUrl: "https://images-assets.nasa.gov/image/PIA12345/PIA12345~medium.jpg",
        sourceUrl: "https://www.nasa.gov/mars/",
        title: "Mars Rover",
        domain: "images-assets.nasa.gov",
      },
      {
        imageUrl: "https://images-assets.nasa.gov/image/PIA12346/PIA12346~medium.jpg",
        sourceUrl: "https://www.nasa.gov/mars/",
        title: "Mars Horizon",
        domain: "nasa.gov",
      },
      {
        imageUrl: "https://www.esa.int/var/esa/storage/images/mars.jpg",
        sourceUrl: "https://www.esa.int/mars",
        title: "ESA Mars",
        domain: "esa.int",
      },
    ]);
  });

  it("returns an empty array when no search steps contain images", () => {
    expect(collectSearchImages(undefined)).toEqual([]);
    expect(collectSearchImages([{ id: "plan", phase: "plan", title: "Plan", status: "done" }])).toEqual([]);
  });

  it("preserves long signed HTTPS image URLs (> 512 chars) and deduplicates size-variant duplicates", () => {
    const longImg = `https://cdn.example.com/signed/photo.jpg?token=${"z".repeat(600)}`;
    const wikiThumb400 = "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Van_Gogh_-_Starry_Night.jpg/400px-Van_Gogh_-_Starry_Night.jpg";
    const wikiThumb1280 = "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Van_Gogh_-_Starry_Night.jpg/1280px-Van_Gogh_-_Starry_Night.jpg";
    const steps: AiExecutionStep[] = [
      {
        id: "media-search",
        phase: "search",
        title: "Found images",
        status: "done",
        images: [
          { imageUrl: longImg, title: "Signed High-Res" },
          { imageUrl: "https://images.example.com/hero.jpg?w=1200&q=90", title: "Hero Large" },
          { imageUrl: "https://images.example.com/hero.jpg?w=400&q=60", title: "Hero Small Duplicate" },
          { imageUrl: wikiThumb400, title: "Starry Night 400px" },
          { imageUrl: wikiThumb1280, title: "Starry Night 1280px Duplicate" },
        ],
      },
    ];
    expect(collectSearchImages(steps)).toEqual([
      { imageUrl: longImg, title: "Signed High-Res", domain: "cdn.example.com" },
      { imageUrl: "https://images.example.com/hero.jpg?w=1200&q=90", title: "Hero Large", domain: "images.example.com" },
      { imageUrl: wikiThumb400, title: "Starry Night 400px", domain: "upload.wikimedia.org" },
    ]);
  });
});

describe("AI Chat user-facing simplification", () => {
  it("hides internal pipeline steps when user-facing search or branch steps exist", () => {
    const steps: AiExecutionStep[] = [
      { id: "analyze", phase: "analyze", title: "Understood your goal", status: "done" },
      { id: "web-search", phase: "search", title: "Found 3 sources", status: "done" },
      { id: "media-search", phase: "search", title: "Found 2 images", status: "done" },
      { id: "plan", phase: "plan", title: "Execution plan ready", status: "done" },
      { id: "layout", phase: "execute", title: "Using Mind Map layout", status: "done" },
      { id: "branch-b1", phase: "execute", title: 'Built branch "Overview"', status: "done" },
      { id: "verify", phase: "verify", title: "Map updated", status: "done" },
    ];

    expect(filterVisibleExecutionSteps(steps).map((s) => s.id)).toEqual([
      "web-search",
      "media-search",
      "branch-b1",
    ]);

    const onlyInternal: AiExecutionStep[] = [
      { id: "analyze", phase: "analyze", title: "Understood your goal", status: "done" },
      { id: "plan", phase: "plan", title: "Formulating execution plan", status: "running" },
    ];
    expect(filterVisibleExecutionSteps(onlyInternal).map((s) => s.id)).toEqual(["analyze", "plan"]);
  });

  it("does not expose model/provider names or internal jargon in zh/en AI Chat copy", () => {
    const forbidden = /\b(?:Grok|GPT|Gemini|OpenAI|Spatial Diff|Red Team)\b|多模型|第二模型|反方挑战者|强制搜图/i;
    for (const locale of ["zh", "en"] as const) {
      const chat = getEditorMessages(locale).aiChat;
      const strings = [
        chat.searchHint,
        chat.requiredSearchHint,
        chat.requiredWebSearchOnlyHint,
        chat.deepResearchLabel,
        chat.deepResearchTitle,
        chat.councilModeLabel,
        chat.councilModeTitle,
        chat.reviewModeLabel,
        chat.reviewModeTitle,
        chat.redTeamBtn,
        chat.quickActions.critique.label,
      ];
      for (const text of strings) {
        expect(text).not.toMatch(forbidden);
      }
    }
  });
});
