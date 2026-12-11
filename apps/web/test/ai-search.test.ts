import { describe, expect, it } from "vitest";
import {
  buildSearchPlan,
  classifySearchSource,
  cleanSearchQuery,
  extractEntityTokens,
  extractPromptDomains,
  isPublicHttpsImageUrl,
  isPublicWebUrl,
  normalizeImageDedupeKey,
  normalizeSearchSources,
  parseGrokMediaSearchResponse,
  planMultiAngleSearchQueries,
} from "../worker/ai-search.js";
import { matchImagesToMapNodesHeuristically, type MapImageCandidateNode } from "../worker/ai-providers.js";

describe("ai-search query refinement and official-source ranking", () => {
  it("strips mind-map boilerplate while preserving the core topic", () => {
    expect(cleanSearchQuery("请帮我画一张关于 Cloudflare D1 官方文档核心特性的思维导图")).toBe("Cloudflare D1 官方文档核心特性");
    expect(cleanSearchQuery("Can you draw a mind map about React 19 official features?")).toBe("React 19 official features");
    expect(cleanSearchQuery("Draw a map of rain in Japanese")).toBe("rain in Japanese");
    expect(cleanSearchQuery("俳句")).toBe("俳句");
    expect(cleanSearchQuery("Pro Plan")).toBe("Pro Plan");
  });

  it("extracts explicit domains and entity tokens from mixed-language prompts", () => {
    expect(extractPromptDomains("参考 https://developers.cloudflare.com/d1/ 和 react.dev 对比")).toEqual([
      "developers.cloudflare.com",
      "react.dev",
    ]);
    expect(extractEntityTokens("帮我查一下 cloudflare d1 和 Loro 的官方文档")).toEqual(["cloudflare", "d1", "loro"]);
    expect(extractEntityTokens("Draw a map of rain in Japanese")).toEqual([]);
  });

  it("classifies official sites, docs portals, and community blogs accurately", () => {
    const context = { entityTokens: ["cloudflare", "d1"] };
    expect(classifySearchSource(new URL("https://developers.cloudflare.com/d1/get-started/"), context)).toBe("official");
    expect(classifySearchSource(new URL("https://github.com/cloudflare/workers-sdk"), context)).toBe("official");
    expect(classifySearchSource(new URL("https://developer.mozilla.org/en-US/docs/Web/API"), context)).toBe("docs");
    expect(classifySearchSource(new URL("https://www.zhihu.com/question/123456"), context)).toBe("community");
    expect(classifySearchSource(new URL("https://blog.example.org/post"), context)).toBe("web");
    expect(classifySearchSource(new URL("https://reference.test/page"), {})).toBe("web");
    expect(classifySearchSource(new URL("https://docs.example.org/getting-started"), {})).toBe("docs");
    expect(classifySearchSource(new URL("https://www.nih.gov/research"), {})).toBe("official");
  });

  it("ranks official documentation above higher-raw-score community posts and filters unsafe URLs", () => {
    const plan = buildSearchPlan({
      tier: "pro",
      intent: "generate_map",
      prompt: "梳理 Cloudflare D1 官方文档限制",
      targetTopicId: "root",
    });

    const ranked = normalizeSearchSources(
      [
        { title: "Zhihu discussion", url: "https://www.zhihu.com/question/999", content: "User opinions.", score: 0.96 },
        { title: "Medium post", url: "https://medium.com/@dev/d1-notes", content: "Blog post.", score: 0.93 },
        { title: "Malicious", url: "javascript:alert(1)", content: "bad" },
        { title: "Cloudflare D1 Limits", url: "https://developers.cloudflare.com/d1/platform/limits/#storage", content: "Official quota limits.", score: 0.80 },
        { title: "Cloudflare D1 Limits dup", url: "https://developers.cloudflare.com/d1/platform/limits/", content: "Duplicate after hash strip.", score: 0.79 },
        { title: "MDN Storage Docs", url: "https://developer.mozilla.org/en-US/docs/Web/API/Storage", content: "MDN docs.", score: 0.82 },
      ],
      { entityTokens: plan.entityTokens, promptDomains: plan.promptDomains },
    );

    expect(ranked.map((item) => ({ url: item.url, sourceType: item.sourceType }))).toEqual([
      { url: "https://developers.cloudflare.com/d1/platform/limits/", sourceType: "official" },
      { url: "https://developer.mozilla.org/en-US/docs/Web/API/Storage", sourceType: "docs" },
      { url: "https://www.zhihu.com/question/999", sourceType: "community" },
      { url: "https://medium.com/@dev/d1-notes", sourceType: "community" },
    ]);
  });

  it("plans complementary multi-angle search queries including bilingual EN expansion for Chinese tech topics", () => {
    const plan = buildSearchPlan({
      tier: "pro",
      intent: "generate_map",
      prompt: "分析 Cloudflare D1 与 Turso 的架构与选型",
      targetTopicId: "root",
    });
    const angles = planMultiAngleSearchQueries(plan, { maxQueries: 3 });
    expect(angles).toHaveLength(3);
    expect(angles[0].angle).toBe("primary");
    expect(angles[1].angle).toBe("cases");
    expect(angles[1].query).toContain("cloudflare");
    expect(angles[2].angle).toBe("critique");
    expect(angles[2].query).toMatch(/limitations|pitfalls/i);
  });

  it("parses Grok web_search (with image search) and x_search responses and rejects unsafe URLs", () => {
    const plan = buildSearchPlan({
      tier: "pro",
      intent: "deepDive",
      prompt: "NASA Artemis mission updates",
      targetTopicId: "root",
    });

    const grokPayload = {
      status: "completed",
      output: [
        {
          type: "web_search_call",
          status: "completed",
          action: {
            type: "search",
            sources: [
              {
                url: "https://www.nasa.gov/mission/artemis-ii/",
                title: "Artemis II - NASA",
                snippet: "NASA Artemis II crewed lunar flyby overview.",
                image_url: "https://images-assets.nasa.gov/image/artemis-ii/artemis-ii~medium.jpg",
              },
              {
                url: "http://127.0.0.1/private-image.png",
                title: "Private SSRF",
                image_url: "http://127.0.0.1/private-image.png",
              },
            ],
          },
        },
        {
          type: "x_search_call",
          status: "completed",
          results: [
            {
              url: "https://x.com/NASA/status/1900000000000000001",
              title: "@NASA on X",
              text: "Artemis II rocket stacking milestone completed at Kennedy Space Center.",
            },
          ],
        },
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "Artemis II updates from NASA and X.",
              annotations: [
                {
                  type: "url_citation",
                  url: "https://x.com/NASA/status/1900000000000000001",
                  title: "@NASA on X",
                },
              ],
            },
          ],
        },
      ],
    };

    const parsed = parseGrokMediaSearchResponse(grokPayload, plan, { requireImageSearch: true, includeXSearch: true });
    expect(parsed.usedXSearch).toBe(true);
    expect(parsed.images).toHaveLength(1);
    expect(parsed.images[0]).toMatchObject({
      imageUrl: "https://images-assets.nasa.gov/image/artemis-ii/artemis-ii~medium.jpg",
      sourceUrl: "https://www.nasa.gov/mission/artemis-ii/",
      domain: "images-assets.nasa.gov",
    });
    expect(parsed.sources.some((s) => s.sourceType === "social" && s.domain === "x.com")).toBe(true);
    expect(parsed.sources.some((s) => s.url === "https://www.nasa.gov/mission/artemis-ii/" && s.imageUrl === "https://images-assets.nasa.gov/image/artemis-ii/artemis-ii~medium.jpg")).toBe(true);
    expect(isPublicHttpsImageUrl("https://images-assets.nasa.gov/image/artemis-ii/artemis-ii~medium.jpg")).toBe(true);
    expect(isPublicHttpsImageUrl("http://images-assets.nasa.gov/image/artemis-ii/artemis-ii~medium.jpg")).toBe(false);
    expect(isPublicHttpsImageUrl("https://127.0.0.1/secret.png")).toBe(false);
  });

  it("preserves angle diversity in deep mode and enforces SSRF-safe public URL checks for web reader", () => {
    const items = [
      { title: "Spec 1", url: "https://docs.example.com/a", content: "Spec A", score: 0.99, angle: "primary" },
      { title: "Spec 2", url: "https://docs.example.com/b", content: "Spec B", score: 0.98, angle: "primary" },
      { title: "Spec 3", url: "https://other.example.com/c", content: "Spec C", score: 0.97, angle: "primary" },
      { title: "Benchmark", url: "https://bench.example.org/d", content: "Benchmark data", score: 0.85, angle: "cases" },
      { title: "Postmortem", url: "https://eng.example.net/e", content: "Caveats and pitfalls", score: 0.80, angle: "critique" },
    ];
    const selected = normalizeSearchSources(items, { maxSources: 3, preserveDiversity: true });
    expect(selected.map((s) => s.angle)).toEqual(["primary", "cases", "critique"]);

    expect(isPublicWebUrl("https://developers.cloudflare.com/d1/")).toBe(true);
    expect(isPublicWebUrl("http://127.0.0.1:8787/secret")).toBe(false);
    expect(isPublicWebUrl("http://169.254.169.254/latest/meta-data/")).toBe(false);
    expect(isPublicWebUrl("http://localhost:3000/")).toBe(false);
    expect(isPublicWebUrl("http://10.0.0.5/internal")).toBe(false);
    expect(isPublicWebUrl("file:///etc/passwd")).toBe(false);
  });

  it("extracts nested image_url objects, media arrays, and balanced JSON image lists with hash-normalized source matching", () => {
    const plan = buildSearchPlan({
      tier: "pro",
      intent: "generate_map",
      prompt: "James Webb Space Telescope images",
      targetTopicId: "root",
    });

    const grokPayload = {
      status: "completed",
      output: [
        {
          type: "web_search_call",
          status: "completed",
          action: {
            type: "search",
            sources: [
              {
                url: "https://science.nasa.gov/mission/webb/#gallery",
                title: "Webb Gallery",
                snippet: "JWST infrared gallery.",
                media: [{ media_url_https: "https://images-assets.nasa.gov/image/webb-1/webb-1~medium.jpg" }],
              },
            ],
          },
        },
        {
          type: "message",
          content: [
            {
              type: "image_url",
              image_url: { url: "https://images-assets.nasa.gov/image/webb-2/webb-2~medium.jpg" },
              source_url: "https://science.nasa.gov/mission/webb/",
              title: "Carina Nebula",
            },
            {
              type: "output_text",
              text: "Notes {not json} followed by {\"images\":[{\"image_url\":\"https://images-assets.nasa.gov/image/webb-3/webb-3~medium.jpg\",\"source_url\":\"https://science.nasa.gov/mission/webb/\",\"title\":\"Pillars of Creation\"}]} and trailing {braces}.",
            },
          ],
        },
      ],
    };

    const parsed = parseGrokMediaSearchResponse(grokPayload, plan, { requireImageSearch: true });
    expect(parsed.images.map((i) => i.imageUrl)).toEqual([
      "https://images-assets.nasa.gov/image/webb-1/webb-1~medium.jpg",
      "https://images-assets.nasa.gov/image/webb-2/webb-2~medium.jpg",
      "https://images-assets.nasa.gov/image/webb-3/webb-3~medium.jpg",
    ]);
    expect(parsed.sources).toContainEqual(expect.objectContaining({
      url: "https://science.nasa.gov/mission/webb/",
      imageUrl: "https://images-assets.nasa.gov/image/webb-1/webb-1~medium.jpg",
    }));
  });

  it("does not cap image count or URL length, deduplicates size variants, and filters low-quality icons/favicons", () => {
    const plan = buildSearchPlan({
      tier: "pro",
      intent: "generate_map",
      prompt: "Comprehensive architecture gallery",
      targetTopicId: "root",
    });

    const longSignedQuery = `sig=${"a".repeat(620)}&expires=1999999999`;
    const longImageUrl = `https://cdn.example.com/photos/signed-hero.jpg?${longSignedQuery}`;
    expect(longImageUrl.length).toBeGreaterThan(600);

    const sources = [
      // 10 distinct high-res images (exceeding legacy 6-image cap)
      ...Array.from({ length: 10 }, (_, idx) => ({
        url: `https://gallery.example.com/item-${idx + 1}`,
        title: `Gallery Photo ${idx + 1}`,
        image_url: `https://images.example.com/photo-${idx + 1}.jpg?w=1200`,
      })),
      // Duplicate of item 1 with a different width/quality param -> should deduplicate
      {
        url: "https://gallery.example.com/item-1-small",
        title: "Gallery Photo 1 Duplicate",
        image_url: "https://images.example.com/photo-1.jpg?w=400&q=70",
      },
      // Very long signed HTTPS image URL (> 512 chars) -> should be kept
      {
        url: "https://gallery.example.com/signed",
        title: "Long Signed Photo",
        image_url: longImageUrl,
      },
      // Low-quality favicon / svg / tiny thumbnail -> should be filtered out
      {
        url: "https://gallery.example.com/noise",
        title: "Site Assets",
        images: [
          "https://gallery.example.com/favicon.ico",
          "https://gallery.example.com/assets/logo.svg",
          "https://gallery.example.com/icons/badge.png",
          "https://images.example.com/tiny-avatar.png?w=32",
        ],
      },
    ];

    const grokPayload = {
      status: "completed",
      output: [
        {
          type: "web_search_call",
          status: "completed",
          action: { type: "search", sources },
        },
      ],
    };

    const parsed = parseGrokMediaSearchResponse(grokPayload, plan, { requireImageSearch: true });
    expect(parsed.images).toHaveLength(11);
    expect(parsed.images.some((img) => img.imageUrl === longImageUrl)).toBe(true);
    expect(parsed.images.filter((img) => img.imageUrl.includes("/photo-1.jpg"))).toHaveLength(1);
    expect(parsed.images.some((img) => img.imageUrl.includes("favicon") || img.imageUrl.endsWith(".svg") || img.imageUrl.includes("/icons/") || img.imageUrl.includes("w=32"))).toBe(false);
    expect(isPublicHttpsImageUrl(longImageUrl)).toBe(true);
  });

  it("deduplicates Wikimedia Commons thumbnail width variants and mirror hosts onto the canonical asset path", () => {
    const thumb400 = "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg/400px-Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg";
    const thumb1280 = "https://upload.wikimedia.org/wikipedia/commons/thumb/e/ea/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg/1280px-Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg";
    const thumbMirror = "https://thumb.wikimedia.org/wikipedia/commons/thumb/e/ea/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg/1280px-Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg?utm_source=commons.wikimedia.org&utm_campaign=index&utm_content=thumbnail";
    const orig = "https://upload.wikimedia.org/wikipedia/commons/e/ea/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg";
    expect(normalizeImageDedupeKey(thumb400)).toBe(orig);
    expect(normalizeImageDedupeKey(thumb1280)).toBe(orig);
    expect(normalizeImageDedupeKey(thumbMirror)).toBe(orig);
    expect(normalizeImageDedupeKey(orig)).toBe(orig);
  });

  it("matches images accurately to specific leaf nodes and never force-attaches unmatched images to root or category branches", () => {
    const candidates: MapImageCandidateNode[] = [
      { path: "0", depth: 0, title: "梵高经典作品导览", subtitle: "从灯下的农家晚餐，到漩涡般的夜空", isLeaf: false, node: {} },
      { path: "0-0", depth: 1, title: "夜景与灯光", subtitle: "灯照在街角，倒映在水里", parentTitle: "梵高经典作品导览", isLeaf: false, node: {} },
      { path: "0-0-0", depth: 2, title: "《星月夜》", subtitle: "天空横向卷动，前景柏树像火焰一样向上伸展", parentTitle: "夜景与灯光", isLeaf: true, node: {} },
      { path: "0-0-1", depth: 2, title: "《夜晚的咖啡馆露台》", subtitle: "阿尔勒街角的暖黄煤气灯", parentTitle: "夜景与灯光", isLeaf: true, node: {} },
      { path: "0-1", depth: 1, title: "人物与室内", subtitle: "饭桌上的双手，卧室里倾斜的线条", parentTitle: "梵高经典作品导览", isLeaf: false, node: {} },
      { path: "0-1-0", depth: 2, title: "《吃土豆的人》", subtitle: "灯下最值得看的不是土豆而是手", parentTitle: "人物与室内", isLeaf: true, node: {} },
      { path: "0-2", depth: 1, title: "花卉与田野", subtitle: "从瓶中的花心，到铺满画面的麦田", parentTitle: "梵高经典作品导览", isLeaf: false, node: {} },
      { path: "0-2-0", depth: 2, title: "《向日葵》", subtitle: "伦敦版的15朵花，同在一瓶，却有不同的黄", parentTitle: "花卉与田野", isLeaf: true, node: {} },
      { path: "0-2-1", depth: 2, title: "《盛开的杏花》", subtitle: "送给新生侄子的画：浅色花枝伸向蓝天", parentTitle: "花卉与田野", isLeaf: true, node: {} },
      { path: "0-3", depth: 1, title: "入门路线与对照看法", subtitle: "先看三幅建立印象，再把两幅画并排看", parentTitle: "梵高经典作品导览", isLeaf: false, node: {} },
    ];

    const images = [
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/e/ea/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg",
        title: "梵高《星月夜》1889",
        domain: "upload.wikimedia.org",
      },
      // Duplicate subject of Starry Night from another host — must NOT be attached to an unrelated branch or root!
      {
        imageUrl: "https://cdn.museum.example/art/Van_Gogh_-_Starry_Night_-_Google_Art_Project.jpg",
        title: "梵高经典作品《星月夜》",
        domain: "cdn.museum.example",
      },
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/4/46/Vincent_Willem_van_Gogh_127.jpg",
        title: "梵高《向日葵》伦敦国家美术馆",
        domain: "upload.wikimedia.org",
      },
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/6/68/Vincent_van_Gogh_-_Almond_blossom_-_Google_Art_Project.jpg",
        title: "梵高《盛开的杏花》1890",
        domain: "upload.wikimedia.org",
      },
      // An image whose title is purely English without Chinese token overlap -> deterministic heuristic must NOT
      // blindly attach it to root or category branches (semantic model handles cross-language matching).
      {
        imageUrl: "https://upload.wikimedia.org/wikipedia/commons/b/b1/Van-willem-vincent-gogh-die-kartoffelesser-03850.jpg",
        title: "The Potato Eaters by Vincent van Gogh",
        domain: "upload.wikimedia.org",
      },
    ];

    const matched = matchImagesToMapNodesHeuristically(candidates, images);
    expect(matched.get("0-0-0")?.imageUrl).toContain("Starry_Night");
    expect(matched.get("0-2-0")?.imageUrl).toContain("Vincent_Willem_van_Gogh_127");
    expect(matched.get("0-2-1")?.imageUrl).toContain("Almond_blossom");
    // Root and abstract category branches must NOT be polluted by forced fallback or duplicate artwork copies!
    expect(matched.has("0")).toBe(false);
    expect(matched.has("0-0")).toBe(false);
    expect(matched.has("0-1")).toBe(false);
    expect(matched.has("0-2")).toBe(false);
    expect(matched.has("0-3")).toBe(false);
    expect(matched.size).toBe(3);
  });

  it("matches cross-language images deterministically via shared citation/source URLs even with zero lexical overlap", () => {
    const ngSunflowersPage = "https://www.nationalgallery.org.uk/paintings/vincent-van-gogh-sunflowers";
    const momaStarryPage = "https://www.moma.org/collection/works/79802";
    const genericMuseumHome = "https://www.nationalgallery.org.uk/";
    const sharedOverviewPage = "https://www.vangoghmuseum.nl/en/art-and-stories/art/vincent-van-gogh";

    const candidates: MapImageCandidateNode[] = [
      {
        path: "0",
        depth: 0,
        title: "梵高经典画作导览",
        isLeaf: false,
        node: {
          citations: [{ id: "c0", sourceName: "National Gallery", sourceKind: "search", url: ngSunflowersPage }],
        },
      },
      {
        path: "0-0",
        depth: 1,
        title: "花卉与静物",
        parentTitle: "梵高经典画作导览",
        isLeaf: false,
        node: {
          citations: [
            { id: "c1", sourceName: "Museum", sourceKind: "search", url: genericMuseumHome },
            { id: "c2", sourceName: "Overview", sourceKind: "search", url: sharedOverviewPage },
          ],
        },
      },
      {
        path: "0-0-0",
        depth: 2,
        title: "《向日葵》",
        subtitle: "1888年 阿尔勒 伦敦版15朵",
        parentTitle: "花卉与静物",
        isLeaf: true,
        node: {
          citations: [
            {
              id: "c3",
              sourceName: "National Gallery",
              sourceKind: "search",
              url: `${ngSunflowersPage}/?utm_source=search#overview`,
            },
            { id: "c4", sourceName: "Overview", sourceKind: "search", url: sharedOverviewPage },
          ],
        },
      },
      {
        path: "0-1-0",
        depth: 2,
        title: "《星月夜》",
        subtitle: "1889年 圣雷米",
        parentTitle: "夜景与星空",
        isLeaf: true,
        node: {
          citations: [
            { id: "c5", sourceName: "MoMA", sourceKind: "search", url: `${momaStarryPage}?locale=en` },
            { id: "c6", sourceName: "Overview", sourceKind: "search", url: sharedOverviewPage },
          ],
        },
      },
      {
        path: "0-2-0",
        depth: 2,
        title: "《吃土豆的人》",
        parentTitle: "人物与室内",
        isLeaf: true,
        node: {
          citations: [{ id: "c7", sourceName: "Overview", sourceKind: "search", url: sharedOverviewPage }],
        },
      },
    ];

    const images = [
      {
        imageUrl: "https://www.nationalgallery.org.uk/media/33443/n-3863-00-000084-hd.jpg",
        sourceUrl: ngSunflowersPage,
        title: "Sunflowers",
        domain: "nationalgallery.org.uk",
      },
      {
        imageUrl: "https://www.moma.org/media/W1siZiIsIjQ2NzUxNyJdXQ.jpg",
        sourceUrl: momaStarryPage,
        title: "The Starry Night",
        domain: "moma.org",
      },
      // Homepage source URL is too generic and must NOT attach to category branch 0-0
      {
        imageUrl: "https://www.nationalgallery.org.uk/media/banner.jpg",
        sourceUrl: genericMuseumHome,
        title: "National Gallery London",
        domain: "nationalgallery.org.uk",
      },
      // Shared overview URL cited by 4 nodes (df > 2) must NOT ambiguously attach to a random node
      {
        imageUrl: "https://www.vangoghmuseum.nl/media/overview.jpg",
        sourceUrl: sharedOverviewPage,
        title: "Van Gogh Museum Collection",
        domain: "vangoghmuseum.nl",
      },
    ];

    const matched = matchImagesToMapNodesHeuristically(candidates, images);
    expect(matched.get("0-0-0")?.imageUrl).toBe("https://www.nationalgallery.org.uk/media/33443/n-3863-00-000084-hd.jpg");
    expect(matched.get("0-1-0")?.imageUrl).toBe("https://www.moma.org/media/W1siZiIsIjQ2NzUxNyJdXQ.jpg");
    expect(matched.has("0")).toBe(false);
    expect(matched.has("0-0")).toBe(false);
    expect(matched.has("0-2-0")).toBe(false);
    expect(matched.size).toBe(2);
  });
});
