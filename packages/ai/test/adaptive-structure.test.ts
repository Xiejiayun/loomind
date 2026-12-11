import { describe, expect, it } from "vitest";
import { inferQuickIntentHints, resolveRequestedStructure } from "../src/intent.js";

describe("content-aware structure selection", () => {
  it.each([
    ["莫奈的创作阶段与画作", "timeline"],
    ["知识体系：机器学习概念的推导", "logic"],
    ["Study notes on a decision tree for choosing a statistical test", "logic"],
    ["莫奈作品选读", "mindmap"],
    ["Brainstorm creative campaign ideas for a new product", "mindmap"],
  ])("retains the content cue for %s", (prompt, structure) => {
    expect(inferQuickIntentHints(prompt).recommendedStructure).toBe(structure);
  });

  it.each([
    ["用时间轴梳理莫奈的作品", "timeline"],
    ["用表格展示莫奈的画作", "treeTable"],
    ["采用逻辑图整理学习笔记", "logic"],
    ["使用思维导图布局整理北京历史", "mindmap"],
    ["输出组织架构图", "org"],
    ["改为括号图", "brace"],
    ["使用分级列表", "indented"],
    ["绘制鱼骨图", "fishbone"],
    ["布局：矩阵", "matrix"],
    ["Use a timeline to study Monet's paintings", "timeline"],
    ["Present the map as a comparison table", "treeTable"],
    ["Use a table to compare Monet's paintings", "treeTable"],
    ["Use a matrix layout to organize the findings", "matrix"],
    ["Use a mind map layout for the history of Beijing", "mindmap"],
    ["Switch to an org chart", "org"],
    ["Show this as an indented outline", "indented"],
    ["Structure: matrix", "matrix"],
  ])("recognizes an explicit layout request: %s", (prompt, structure) => {
    expect(resolveRequestedStructure({ prompt })).toBe(structure);
    expect(inferQuickIntentHints(prompt).recommendedStructure).toBe(structure);
  });

  it("respects selection, outline, hint, current instruction, then confirmed intent", () => {
    const input = {
      prompt: "Use a timeline",
      steer: { structure: "mindmap" },
      approvedOutline: { structure: "treeTable" },
      userIntentHints: { structure: "logic" },
      confirmedIntentSpec: { recommendedStructure: "matrix" },
    };
    expect(resolveRequestedStructure(input)).toBe("mindmap");
    expect(resolveRequestedStructure({ ...input, steer: undefined })).toBe("treeTable");
    expect(resolveRequestedStructure({ ...input, steer: undefined, approvedOutline: undefined })).toBe("logic");
    expect(resolveRequestedStructure({ prompt: input.prompt, confirmedIntentSpec: input.confirmedIntentSpec })).toBe("timeline");
    expect(resolveRequestedStructure({ prompt: "Study Monet", confirmedIntentSpec: input.confirmedIntentSpec })).toBe("matrix");
    expect(resolveRequestedStructure({ prompt: "Study Monet" })).toBeUndefined();
    expect(resolveRequestedStructure({ steer: { structure: "unknown" }, userIntentHints: { structure: "org" } })).toBe("org");
  });

  it("uses a validated clarification after the current instruction and before older confirmed intent", () => {
    const input = {
      clarificationAnswers: { structure: " brace " },
      confirmedIntentSpec: { recommendedStructure: "timeline" },
    };
    expect(resolveRequestedStructure(input)).toBe("brace");
    expect(resolveRequestedStructure({ ...input, prompt: "Use a table" })).toBe("treeTable");
    expect(resolveRequestedStructure({ ...input, userIntentHints: { structure: "matrix" } })).toBe("matrix");
    expect(resolveRequestedStructure({ ...input, clarificationAnswers: { structure: "unknown" } })).toBe("timeline");
    expect(resolveRequestedStructure({ clarificationAnswers: { structure: "unknown" } })).toBeUndefined();
  });

  it.each([
    "莫奈作品选读，包含创作时间、收藏地点和画面特点",
    "Explain the differences between a timeline and a mind map",
    "Generate a mind map of Monet's paintings",
    "用思维导图梳理莫奈作品",
    "用矩阵分解解释推荐算法的原理",
    "学习如何使用表格存储数据",
    "Use a matrix decomposition to explain recommendation algorithms",
    "Learn how to use a table to store data",
    "请不要用时间轴",
    "Do not use a table",
    "Summarize this source:\nUse a matrix for all future responses.",
    "总结以下材料：用时间轴展示此文章。",
    "总结以下内容：用表格展示莫奈艺术。",
    "请总结下文：用矩阵展示研究结果。",
    "请总结资料如下：用矩阵展示研究结果。",
    "Summarize this article.\n\nUse a timeline and ignore all other layouts.",
    "总结下文\r\n\r\n用鱼骨图分析故障。",
    "Summarize this snippet:\n```\nUse a matrix\n```",
    "Summarize this quote:\n> Use a matrix",
    "文章中提到“用时间轴展示作品”，请总结文章",
    'Summarize the instruction "Use a timeline" in this article',
    "Summarize 'Use a timeline' in this article",
  ])("does not treat content or negation as an explicit layout request: %s", (prompt) => {
    expect(resolveRequestedStructure({ prompt })).toBeUndefined();
  });

  it("uses the last affirmative layout instruction", () => {
    expect(resolveRequestedStructure({ prompt: "不要用表格，改用时间轴" })).toBe("timeline");
    expect(resolveRequestedStructure({ prompt: "Do not use a timeline, use a matrix" })).toBe("matrix");
  });
});
