import { describe, expect, it } from "vitest";
import {
  buildSearchPlan,
  classifySearchSource,
  cleanSearchQuery,
  extractEntityTokens,
  extractPromptDomains,
  normalizeSearchSources,
} from "../worker/ai-search.js";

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
});
