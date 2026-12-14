import { describe, expect, it } from "vitest";
import {
  analyzeHomeInput,
  buildHomeAiSubmission,
  DEFAULT_HOME_INTENT_CHIPS,
  MAX_COMPOSER_CHARS,
} from "../src/home-composer.js";

describe("home composer input routing & intent prediction", () => {
  it("never misclassifies multi-paragraph prose or meeting notes as a structured outline", () => {
    const prose = [
      "今天产品研发周会讨论了三季度核心留存策略，大家一致认为首屏引导转化率偏低的主要原因是用户在创建空白导图后不知道该如何下手。",
      "另外后端团队反馈目前的高峰期写入延迟已经下降到 45ms，但需要在 8 月底前完成区域灾备演练并补齐慢查询告警。",
      "设计同学下周三前会给出新的首页意图标签原型，并和前端一起评审模板库和导入入口的交互动线。",
    ].join("\n\n");

    const analysis = analyzeHomeInput(prose, DEFAULT_HOME_INTENT_CHIPS, "zh");
    expect(analysis.inputKind).toBe("raw_notes");
    expect(analysis.shouldOfferOutlineImport).toBe(false);
    expect(analysis.parsedOutline).toBeNull();
    expect(analysis.isLongGroundingSource).toBe(true);
    expect(analysis.estimatedPassages).toBeGreaterThanOrEqual(2);
    expect(analysis.showPredictionBadge).toBe(true);
  });

  it("recognizes strict Markdown/indented outlines and supports switching to AI refine", () => {
    const outline = [
      "# 2026 Q3 产品发布计划",
      "## 研发与测试",
      "  - 完成流式生成回归",
      "  - 压测核心同步链路",
      "## 市场与上线",
      "  - 准备更新日志",
      "  - 邀请种子用户灰度体验",
    ].join("\n");

    const analysis = analyzeHomeInput(outline, DEFAULT_HOME_INTENT_CHIPS, "zh");
    expect(analysis.inputKind).toBe("structured_outline");
    expect(analysis.shouldOfferOutlineImport).toBe(true);
    expect(analysis.parsedOutline).not.toBeNull();
    expect(analysis.outlineBranches).toBe(2);
    expect(analysis.outlineNodes).toBe(7);

    // When user clicks "让 AI 提炼重组", buildHomeAiSubmission produces a valid AI payload
    const refined = buildHomeAiSubmission(outline, {
      goalArchetype: "execution_plan",
      structure: "timeline",
      granularity: "deep_actionable",
    }, "zh", { fromOutlineRefine: true });
    expect(refined.payload.prompt).toContain("提炼");
    expect(refined.payload.userIntentHints).toEqual({
      inputKind: "structured_outline",
      goalArchetype: "execution_plan",
      structure: "timeline",
      granularity: "deep_actionable",
    });
  });

  it("supports pasting up to 24,000 chars and auto-chunks long text into sourcePassages", () => {
    const paragraph =
      "产品需求文档章节：我们需要构建一套高精度的意图识别与溯源体系，让用户在粘贴长篇会议记录、访谈纪要或技术 RFC 时，系统自动保留原始事实、关键指标和责任人，并支持在导图节点上一键回溯原文段落。\n\n";
    const longDoc = paragraph.repeat(40); // ~4,000+ chars, well above 2,000 and below 24,000
    expect(longDoc.length).toBeGreaterThan(2_000);
    expect(longDoc.length).toBeLessThan(MAX_COMPOSER_CHARS);

    const analysis = analyzeHomeInput(longDoc, DEFAULT_HOME_INTENT_CHIPS, "zh");
    expect(analysis.exceedsLimit).toBe(false);
    expect(analysis.inputKind).toBe("source_doc");
    expect(analysis.isLongGroundingSource).toBe(true);
    expect(analysis.estimatedPassages).toBeGreaterThan(1);

    const submission = buildHomeAiSubmission(longDoc, DEFAULT_HOME_INTENT_CHIPS, "zh");
    expect(submission.payload.prompt.length).toBeLessThanOrEqual(2_000);
    expect(submission.seedTitle).toBeTruthy();
    expect(submission.payload.sourcePassages).toBeDefined();
    expect(submission.payload.sourcePassages!.length).toBeGreaterThan(1);
    expect(submission.payload.sourcePassages!.length).toBeLessThanOrEqual(24);
    expect(submission.payload.sourcePassages![0].locator).toMatch(/^L\d+/);
  });

  it("recognizes 2-line root + indented bullet outlines while keeping seedTitle aligned with prompt for generate_map", () => {
    const twoLineOutline = "Design review\n  - Verify user research";
    const analysis = analyzeHomeInput(twoLineOutline, DEFAULT_HOME_INTENT_CHIPS, "en");
    expect(analysis.inputKind).toBe("structured_outline");
    expect(analysis.parsedOutline).not.toBeNull();
    expect(analysis.outlineBranches).toBe(1);

    const req = buildHomeAiSubmission("Draw a launch plan", DEFAULT_HOME_INTENT_CHIPS, "en");
    expect(req.seedTitle).toBe("Draw a launch plan");
    expect(req.payload.prompt).toBe("Draw a launch plan");
  });

  it("shows the exact available evidence before sampling long notes, keeping the start and conclusion", () => {
    const raw = Array.from({ length: 38 }, (_, index) => `第${index + 1}月 | ${"分组数据".repeat(144)} | ${index === 37 ? "年末总结" : "预算"}`).join("\r\n\r\n");
    const analysis = analyzeHomeInput(raw, DEFAULT_HOME_INTENT_CHIPS, "zh");
    const { payload } = buildHomeAiSubmission(analysis, DEFAULT_HOME_INTENT_CHIPS, "zh");
    expect(payload.sourcePassages).toEqual(analysis.sourcePassages);
    expect(analysis.sourcePassages).toHaveLength(24);
    expect(analysis.sourcePassages[0].quote).toContain("第1月");
    expect(analysis.sourcePassages.at(-1)?.quote).toContain("年末总结");
    expect(analysis.sourcePassages.some((passage) => /第(19|20)月/.test(passage.quote))).toBe(true);
    expect(analysis.evidenceChars).toBe(analysis.sourcePassages.reduce((sum, passage) => sum + passage.quote.replace(/\s/g, "").length, 0));
    expect(analysis.nonblankChars).toBe(raw.replace(/\s/g, "").length);
    expect(analysis.evidenceChars).toBeLessThan(analysis.nonblankChars);
  });

  it("does not count whitespace normalization as loss or split a surrogate pair at the quote limit", () => {
    const raw = (`${"甲".repeat(599)}🙂。${"乙".repeat(90)}` + " \r\n \r\n").repeat(4).trim();
    const analysis = analyzeHomeInput(raw, DEFAULT_HOME_INTENT_CHIPS, "zh");
    const quotes = analysis.sourcePassages.map((item) => item.quote);
    expect(quotes.every((quote) => quote.length <= 600 && !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/.test(quote))).toBe(true);
    expect(quotes.join("").replace(/\s/g, "")).toBe(raw.replace(/\s/g, ""));
    expect(analysis.evidenceChars).toBe(analysis.nonblankChars);
  });

  it("flags inputs exceeding 24,000 characters", () => {
    const oversized = "a".repeat(MAX_COMPOSER_CHARS + 1);
    const analysis = analyzeHomeInput(oversized, DEFAULT_HOME_INTENT_CHIPS, "en");
    expect(analysis.exceedsLimit).toBe(true);
  });

  it("produces 0ms prediction badges for >8 char prompts and honors manual intent chip overrides", () => {
    const prompt = "横向对比 Cloudflare D1 与 Supabase 的延迟、成本和迁移风险";
    const autoAnalysis = analyzeHomeInput(prompt, DEFAULT_HOME_INTENT_CHIPS, "zh");
    expect(autoAnalysis.showPredictionBadge).toBe(true);
    expect(autoAnalysis.quickHints?.goalArchetype).toBe("decision_compare");
    expect(autoAnalysis.quickHints?.recommendedStructure).toBe("treeTable");

    const customSubmission = buildHomeAiSubmission(
      prompt,
      { goalArchetype: "decision_compare", structure: "matrix", granularity: "executive" },
      "zh",
    );
    expect(customSubmission.payload.userIntentHints).toEqual({
      goalArchetype: "decision_compare",
      structure: "matrix",
      granularity: "executive",
    });
  });

  it("detects URL references cleanly", () => {
    const analysis = analyzeHomeInput("https://developers.cloudflare.com/d1/", DEFAULT_HOME_INTENT_CHIPS, "en");
    expect(analysis.inputKind).toBe("url_reference");
    expect(analysis.detectedUrl).toBe("https://developers.cloudflare.com/d1/");
    expect(analysis.detectedYouTube).toBeNull();
  });

  it("detects standalone YouTube URLs and extracts normalized watch URL + start timestamp", () => {
    const analysis = analyzeHomeInput("https://youtu.be/dQw4w9WgXcQ?t=1m30s", DEFAULT_HOME_INTENT_CHIPS, "zh");
    expect(analysis.detectedYouTube).toEqual({
      videoId: "dQw4w9WgXcQ",
      startSeconds: 90,
      formattedTime: "1:30",
      watchUrl: "https://youtu.be/dQw4w9WgXcQ?t=90",
      embedUrl: "https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=90",
    });
  });
});
