import { describe, expect, it } from "vitest";
import { exportToXMind, getTemplate, richTextToPlainText } from "@mindmap/core";
import {
  analyzeHomeInput,
  buildHomeAiSubmission,
  createDocumentFromBuiltinTemplate,
  DEFAULT_HOME_INTENT_CHIPS,
  getHomeScenarioStarters,
  importMindmapDocumentFromFile,
  listBuiltinTemplates,
  MAX_COMPOSER_CHARS,
} from "../src/home-composer.js";

function makeMockFile(name: string, content: string | Uint8Array): Pick<File, "name" | "size" | "text" | "arrayBuffer"> {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  return {
    name,
    size: bytes.byteLength,
    text: async () => (typeof content === "string" ? content : new TextDecoder().decode(content)),
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  };
}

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
  });

  it("provides 4 bilingual scenario starters with matched structures", () => {
    const zhStarters = getHomeScenarioStarters("zh");
    const enStarters = getHomeScenarioStarters("en");
    expect(zhStarters).toHaveLength(4);
    expect(enStarters).toHaveLength(4);
    expect(zhStarters.map((s) => s.structure)).toEqual(["timeline", "matrix", "fishbone", "logic"]);
  });
});

describe("home 14 built-in templates & direct file import", () => {
  it("surfaces all 14 built-in templates and creates valid documents", () => {
    const templates = listBuiltinTemplates();
    expect(templates).toHaveLength(14);
    for (const tpl of templates) {
      const doc = createDocumentFromBuiltinTemplate(tpl.id);
      expect(doc.sheets.length).toBeGreaterThanOrEqual(1);
      expect(doc.sheets[0].structure).toBe(tpl.structure);
    }
  });

  it("imports .md, .opml, .json, and .xmind files directly into MindmapDocument", async () => {
    const mdFile = makeMockFile("roadmap.md", "# Release Roadmap\n## Phase 1\n- Beta launch\n## Phase 2\n- GA\n");
    const mdRes = await importMindmapDocumentFromFile(mdFile, "en");
    expect(mdRes.format).toBe("markdown");
    expect(richTextToPlainText(mdRes.document.sheets[0].rootTopic.title)).toBe("Release Roadmap");

    const opmlXml = `<?xml version="1.0" encoding="UTF-8"?><opml version="2.0"><head><title>OPML Map</title></head><body><outline text="Root"><outline text="Branch A"/><outline text="Branch B"/></outline></body></opml>`;
    const opmlRes = await importMindmapDocumentFromFile(makeMockFile("notes.opml", opmlXml), "en");
    expect(opmlRes.format).toBe("opml");
    expect(opmlRes.document.sheets[0].rootTopic.children).toHaveLength(2);

    const baseDoc = getTemplate("swot-matrix").create();
    const jsonRes = await importMindmapDocumentFromFile(makeMockFile("backup.json", JSON.stringify(baseDoc)), "zh");
    expect(jsonRes.format).toBe("json");
    expect(jsonRes.document.sheets[0].structure).toBe("matrix");

    const xmindBytes = exportToXMind(baseDoc);
    const xmindRes = await importMindmapDocumentFromFile(makeMockFile("strategy.xmind", xmindBytes), "zh");
    expect(xmindRes.format).toBe("xmind");
    expect(xmindRes.xmindReport).toBeDefined();
    expect(richTextToPlainText(xmindRes.document.sheets[0].rootTopic.title)).toBe(
      richTextToPlainText(baseDoc.sheets[0].rootTopic.title),
    );
  });

  it("rejects unsupported file extensions cleanly", async () => {
    await expect(
      importMindmapDocumentFromFile(makeMockFile("image.png", "not-a-map"), "en"),
    ).rejects.toThrow(/Unsupported file format/i);
  });
});
