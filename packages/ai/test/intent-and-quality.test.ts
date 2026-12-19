import { describe, expect, it, vi } from "vitest";
import {
  computeSheetLayout,
  createDocument,
  createSheet,
  createTopic,
  JOURNAL_THEME,
  LocalImmerSyncAdapter,
  richTextToPlainText,
} from "@loomind/core";
import {
  applyAiCommandsDetailed,
  buildPivotSuggestions,
  classifyInputKind,
  createHttpAiTransport,
  evaluateAndRepairGeneratedMap,
  executeRemoteAiStream,
  extractSourcePassages,
  inferQuickIntentHints,
  intentSpecToSheetProfile,
  MindmapIntentSpecSchema,
  reconcileStreamingTree,
  runNodeAiActionDetailed,
  sanitizeAiMindmapPartial,
  serializeAiContext,
  streamGenerateMindmap,
  type MindmapIntentSpec,
} from "../src/index.js";

function sseResponse(blocks: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const block of blocks) controller.enqueue(encoder.encode(block));
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

describe("@loomind/ai Wave 2: intent spec, passage extraction, rich streaming, undo & quality guardrails", () => {
  it("classifies raw prose/meeting notes separately from strict indented/markdown outlines", () => {
    const meetingNotes = [
      "今天下午我们讨论了 Q3 商业化增长方案，结论是优先把自助转化率从 2.1% 提升到 4.5%。",
      "产品侧需要在一周内补齐免费体验入口，并在导图生成后给出可一键调整视角的快捷按钮。",
      "工程侧负责解耦 Tavily 强依赖并把首字延迟降到 1.5 秒以内，下周五做一次灰度验证。",
    ].join("\n");
    const prose = classifyInputKind(meetingNotes);
    expect(prose.inputKind).toBe("raw_notes");
    expect(prose.shouldOfferOutlineImport).toBe(false);

    const strictOutline = [
      "# Q3 Launch Plan",
      "- Phase 1: Beta",
      "  - Invite 50 design partners",
      "- Phase 2: GA",
      "  - Publish pricing & docs",
    ].join("\n");
    const outline = classifyInputKind(strictOutline);
    expect(outline.inputKind).toBe("structured_outline");
    expect(outline.shouldOfferOutlineImport).toBe(true);

    expect(classifyInputKind("https://developers.cloudflare.com/d1/").inputKind).toBe("url_reference");
    expect(classifyInputKind("如何设计高可用分布式缓存？").inputKind).toBe("question");
    expect(classifyInputKind("增长").inputKind).toBe("topic_seed");
  });

  it("infers accurate quick intent hints, grounding policy, and ambiguity scores in 0ms", () => {
    const vague = inferQuickIntentHints("增长", { locale: "zh" });
    expect(vague.ambiguityScore).toBeGreaterThanOrEqual(0.7);

    const compare = inferQuickIntentHints("对比 Cloudflare D1 和 Turso SQLite 的定价、延迟与扩展限制，输出树表", { locale: "zh" });
    expect(compare.goalArchetype).toBe("decision_compare");
    expect(compare.recommendedStructure).toBe("treeTable");
    expect(compare.groundingPolicy).toBe("web_verify");
    expect(compare.ambiguityScore).toBeLessThan(0.4);

    const rca = inferQuickIntentHints("支付超时故障根因复盘，输出鱼骨图，必须包含告警与回滚", { locale: "zh" });
    expect(rca.goalArchetype).toBe("root_cause");
    expect(rca.recommendedStructure).toBe("fishbone");
    expect(rca.groundingPolicy).toBe("none");
    expect(rca.constraints.mustInclude).toEqual(expect.arrayContaining(["告警", "回滚"]));

    const roadmap = inferQuickIntentHints("Q3 mobile launch roadmap with 4 phases, tasks and KPIs", { locale: "en" });
    expect(roadmap.goalArchetype).toBe("execution_plan");
    expect(roadmap.recommendedStructure).toBe("timeline");
    expect(roadmap.granularity).toBe("deep_actionable");
    expect(roadmap.groundingPolicy).toBe("none");
    expect(roadmap.constraints.targetBranchCount).toBe(4);
    expect(roadmap.constraints.includeTasks).toBe(true);
    expect(roadmap.constraints.includeMetrics).toBe(true);

    // Tightened WEB_VERIFY_RE: generic strategies and personal plans stay offline (`none`)
    const strategy = inferQuickIntentHints("Brainstorm a developer-first Go-To-Market strategy for an open-source SDK", { locale: "en" });
    expect(strategy.goalArchetype).toBe("brainstorm_strategy");
    expect(strategy.groundingPolicy).toBe("none");

    // Medium pasted meeting notes stay `raw_notes` (Tier A), while long PRDs (>1200 chars) become `source_doc` (Tier C)
    const shortNotes = inferQuickIntentHints("将以下周会纪要整理为会议决策", {
      hasSourcePassages: true,
      sourceChars: 520,
      locale: "zh",
    });
    expect(shortNotes.inputKind).toBe("raw_notes");
    expect(shortNotes.goalArchetype).toBe("meeting_sop");
    expect(shortNotes.expectedTier).toBe("A");
    expect(shortNotes.groundingPolicy).toBe("user_sources_only");

    const longPrd = inferQuickIntentHints("提炼这份长篇 PRD 草案的核心目标与模块", {
      hasSourcePassages: true,
      sourceChars: 1_800,
      locale: "zh",
    });
    expect(longPrd.inputKind).toBe("source_doc");
    expect(longPrd.goalArchetype).toBe("source_synthesis");
    expect(longPrd.expectedTier).toBe("C");

    // Existing map edits never trigger web search
    const mapEdit = inferQuickIntentHints("针对当前选中的「支付风控」分支，补充 4 个反欺诈规则子节点，不要改动其他分支", {
      hasExistingMap: true,
      locale: "zh",
    });
    expect(mapEdit.inputKind).toBe("map_edit");
    expect(mapEdit.groundingPolicy).toBe("none");
    expect(mapEdit.expectedTier).toBe("A");
  });

  it("keeps the next punctuation mark and surrogate pair when a passage ends at 600 characters", () => {
    for (const report of ["甲".repeat(600) + "。后续结论", "乙".repeat(599) + "📑后续结论"]) {
      const passages = extractSourcePassages(report);
      expect(passages.map(({ quote }) => quote).join("")).toBe(report);
      expect(passages.every(({ quote }) => quote.length <= 600 && !/[\uD800-\uDBFF]$/.test(quote))).toBe(true);
    }
  });

  it("splits long text into line-located sourcePassages bounded at 24 passages", () => {
    const lines = Array.from({ length: 60 }, (_, idx) =>
      idx % 5 === 0
        ? `## Section ${idx / 5 + 1}`
        : `Line ${idx + 1}: Detailed engineering notes covering architecture constraints and SLA metrics.`,
    );
    const passages = extractSourcePassages(lines.join("\n"), {
      sourceName: "PRD v2.md",
      sourceKind: "text",
      maxPassages: 24,
      maxQuoteChars: 360,
    });
    expect(passages.length).toBeGreaterThan(3);
    expect(passages.length).toBeLessThanOrEqual(24);
    expect(passages[0]).toMatchObject({
      id: "src-1",
      sourceName: "PRD v2.md",
      sourceKind: "text",
      locator: expect.stringMatching(/^L\d+(?:-L\d+)?$/),
    });
    expect(passages.every((p) => p.quote.length > 0 && p.quote.length <= 360)).toBe(true);
  });

  it("converts MindmapIntentSpec into SheetIntentProfile and builds contextual PivotSuggestions", () => {
    const spec: MindmapIntentSpec = MindmapIntentSpecSchema.parse({
      topic: "Cloudflare D1 vs Turso",
      goalSummary: "Compare Cloudflare D1 and Turso across latency, cost, and operational limits",
      inputKind: "question",
      goalArchetype: "decision_compare",
      recommendedStructure: "treeTable",
      recommendedPalette: "prism-vibrant",
      granularity: "standard",
      audienceAndTone: { role: "Backend Architect", tone: "analytical" },
      groundingPolicy: "web_verify",
      constraints: { targetBranchCount: 4, includeMetrics: true, mustInclude: ["Latency", "Pricing"] },
      ambiguity: {
        score: 0.15,
        assumptions: [{ key: "structure", label: "Layout", value: "treeTable" }],
      },
    });
    const profile = intentSpecToSheetProfile(spec);
    expect(profile.goal).toContain("Compare Cloudflare D1");
    expect(profile.scenario).toBe("decision_compare");
    expect(profile.granularity).toBe("standard");
    expect(profile.constraints).toEqual(expect.arrayContaining(["Branches: 4", "Must include: Latency"]));

    const pivots = buildPivotSuggestions(spec, "en");
    expect(pivots.length).toBeGreaterThanOrEqual(3);
    expect(pivots.some((p) => p.kind === "red_team")).toBe(true);

    // Chinese topic under English UI keeps UI labels in English while generating Chinese follow-up prompts
    const zhSpec = MindmapIntentSpecSchema.parse({
      topic: "北京历史",
      goalSummary: 'Strategy & ideation for "北京历史"',
      inputKind: "topic_seed",
      goalArchetype: "brainstorm_strategy",
      recommendedStructure: "timeline",
      granularity: "standard",
      audienceAndTone: { tone: "creative" },
      groundingPolicy: "none",
      constraints: { language: "Chinese" },
      ambiguity: { score: 0.2, assumptions: [] },
    });
    const zhPivotsInEnUi = buildPivotSuggestions(zhSpec, "en");
    expect(zhPivotsInEnUi[0].label).toBe("Turn into Action Plan");
    expect(zhPivotsInEnUi[0].prompt).toContain("围绕「北京历史」");
    expect(zhPivotsInEnUi[0].prompt).not.toMatch(/^Reframe /);
  });

  it("keeps journal IDs in streamed recommendations and style edits", () => {
    const recommended = { recommendedPalette: "apricot-paper", recommendedSkeleton: "illustrated-journal" } as const;
    expect(sanitizeAiMindmapPartial({ ...recommended, root: { title: "Memories" } })).toMatchObject(recommended);
    const adapter = new LocalImmerSyncAdapter(createDocument());
    const style = { paletteId: "apricot-paper", skeletonId: "illustrated-journal" } as const;
    applyAiCommandsDetailed(adapter, adapter.getDocument().activeSheetId, [{ kind: "setStyle", ...style }], "journal");
    expect(adapter.getDocument().theme).toMatchObject(style);
  });

  it("matches semantic hints in the existing generation stream, with local fallbacks and one-step undo", async () => {
    const doc = createDocument([createSheet("s1", "Draft", createTopic("root", "Draft"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const partial = {
      title: "世代相传",
      recommendedSkeleton: "illustrated-journal" as const,
      root: {
        title: "世代相传", illustrationHint: "🧬",
        children: [
          { title: "守住底线", illustrationHint: "🛡️", children: [{ title: "不泄露具体身份", illustrationHint: "👀" }] },
          { title: "基因研究", illustrationHint: "<svg/>" },
          { title: "学习计划", subtitle: "化学", illustrationHint: "🤖🧠" },
          { title: "篮球比赛", illustrationHint: "💡" },
        ],
      },
    };
    const sanitized = sanitizeAiMindmapPartial(partial);
    expect(sanitized.root?.illustrationHint).toBe("🧬");
    expect(sanitized.root?.children?.[0]?.children?.[0]).not.toHaveProperty("illustrationHint");
    expect(sanitized.root?.children?.[1]).not.toHaveProperty("illustrationHint");
    expect(sanitized.root?.children?.[2]).not.toHaveProperty("illustrationHint");
    const stream = vi.fn(async function* () {
      yield { event: "map_patch" as const, data: { partial: { root: { title: "世代", illustrationHint: "🧬" } } } };
      yield { event: "map_patch" as const, data: { partial } };
      yield { event: "done" as const, data: { summary: "Done", appliedCount: 6 } };
    });
    await streamGenerateMindmap({
      adapter, sheetId: "s1", prompt: "世代相传，插画手账", transport: { stream }, tier: "pro", locale: "zh",
    });
    expect(stream).toHaveBeenCalledTimes(1);
    const result = adapter.getDocument();
    const root = result.sheets[0].rootTopic;
    expect(result.theme.skeletonId).toBe("illustrated-journal");
    expect(richTextToPlainText(root.title)).toBe("世代相传");
    expect(root.illustrationHint).toBe("fluent-dna");
    expect(root.children[0].illustrationHint).toBe("fluent-shield");
    expect(root.children[0].children[0].illustrationHint).toBeUndefined();
    expect(result.assets).toEqual({});
    expect(JSON.stringify(root)).not.toMatch(/illustrationId|<svg|🧬|🛡/);
    const layout = computeSheetLayout(result);
    expect([root, ...root.children].map(topic => layout.nodes.get(topic.id)?.illustration)).toEqual([
      "fluent-dna", "fluent-shield", "fluent-dna", "fluent-test-tube", "fluent-basketball",
    ]);
    adapter.undo();
    expect(adapter.getDocument()).toEqual(doc);
  });

  it("retains suggestions on an ordinary map without changing the theme until the user enables illustrations", () => {
    const doc = createDocument([createSheet("s1", "Draft", createTopic("root", "Draft"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    reconcileStreamingTree(adapter, "s1", "root", {
      title: "Plan A", illustrationHint: "🏊", children: [{ title: "Part 1", illustrationHint: "🥽" }],
    }, "plan");
    const result = adapter.getDocument();
    const child = result.sheets[0].rootTopic.children[0];
    expect(result.theme).toEqual(doc.theme);
    expect(computeSheetLayout(result).nodes.get(child.id)?.illustration).toBeUndefined();
    adapter.applyCommand({ type: "theme/set", sheetId: "s1", patch: JOURNAL_THEME });
    const { nodes } = computeSheetLayout(adapter.getDocument());
    expect(nodes.get("root")?.illustration).toBe("fluent-person-swimming");
    expect(nodes.get(child.id)?.illustration).toBe("fluent-goggles");
  });

  it("never overwrites hidden or pinned art and prunes only the automatic hint on a final correction", () => {
    const root = createTopic("root", "核心机制", { illustrationId: "none" });
    const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("s1", "Draft", root)]));
    const patch = { title: "核心机制", illustrationHint: "🤖" };
    reconcileStreamingTree(adapter, "s1", "root", patch, "art");
    expect(reconcileStreamingTree(adapter, "s1", "root", patch, "art").updatedNodes).toBe(0);
    expect(adapter.getDocument().sheets[0].rootTopic).toMatchObject({ illustrationId: "none", illustrationHint: "fluent-robot" });
    adapter.applyCommand({ type: "topic/setIllustration", sheetId: "s1", topicId: "root", illustrationId: "fluent-panda" });
    reconcileStreamingTree(adapter, "s1", "root", { title: "核心机制" }, "art", { pruneRemoved: true });
    expect(adapter.getDocument().sheets[0].rootTopic.illustrationId).toBe("fluent-panda");
    expect(adapter.getDocument().sheets[0].rootTopic.illustrationHint).toBeUndefined();
  });

  it("restyles only the selected sheet when multiple sheets inherit the document theme", () => {
    const doc = createDocument([createSheet("first", "First"), createSheet("next", "Next")]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const style = { paletteId: "deep-space", skeletonId: "illustrated-journal" } as const;
    applyAiCommandsDetailed(adapter, "next", [{ kind: "setStyle", ...style }], "restyle");
    expect(adapter.getDocument().theme).toEqual(doc.theme);
    expect(adapter.getDocument().sheets[0]).toEqual(doc.sheets[0]);
    expect(adapter.getDocument().sheets[1].theme).toMatchObject(style);
    adapter.undo();
    expect(adapter.getDocument()).toEqual(doc);
  });

  it("applies structures, palettes, markers, notes, callouts, properties, edgeLabels, 4-state tasks, citations, summaries, boundaries, relationships, and sheet intent under deterministic single-step Undo", async () => {
    const doc = createDocument([createSheet("s1", "Untitled", createTopic("root", "Untitled"))]);
    const adapter = new LocalImmerSyncAdapter(doc);

    const spec: MindmapIntentSpec = MindmapIntentSpecSchema.parse({
      topic: "Database Selection",
      goalSummary: "Compare SQLite edge databases",
      inputKind: "question",
      goalArchetype: "decision_compare",
      recommendedStructure: "matrix",
      recommendedPalette: "blueprint",
      granularity: "deep_actionable",
      audienceAndTone: { tone: "analytical" },
      groundingPolicy: "user_sources_only",
      constraints: { includeTasks: true },
      ambiguity: { score: 0.12, assumptions: [] },
    });

    const partial1 = {
      title: "Database Selection",
      recommendedStructure: "matrix",
      recommendedPalette: "blueprint",
      recommendedSkeleton: "technical-elbow",
      root: {
        title: "Database Selection",
        children: [
          {
            title: "Cloudflare D1",
            markers: ["priority:1", "star:gold"],
            note: "### Notes\nNative Workers binding.",
            callout: "Recommended",
            edgeLabel: "Native Edge",
            properties: [
              { key: "Latency", value: "<20ms", kind: "text" },
              { key: "Score", value: "9/10", kind: "score" },
            ],
            task: { status: "in_progress", priority: 1, owner: "Alice", progress: 60 },
            origin: "source",
            citations: [{ id: "src-1", sourceName: "PRD", sourceKind: "text", locator: "L1-L10", quote: "D1 runs at edge" }],
            children: [{ title: "Verify read replication", task: "blocked" }],
          },
        ],
      },
    };

    const partial2 = {
      ...partial1,
      root: {
        ...partial1.root,
        children: [
          ...partial1.root.children,
          {
            title: "Turso libSQL",
            markers: ["flag:blue"],
            properties: [{ key: "Latency", value: "<30ms", kind: "text" }],
            children: [{ title: "Multi-region embedded replicas" }],
          },
        ],
      },
      summaries: [{ parentPath: "0", startIndex: 0, endIndex: 1, brace: "bracket", title: "Edge SQLite Shortlist" }],
      boundaries: [{ targetPath: "0-0", shape: "rounded", title: "Primary Choice" }],
      relationships: [{ fromPath: "0-0", toPath: "0-1", title: "Alternative to", semanticKind: "contradicts", arrow: "both" }],
    };

    const nowSpy = vi.spyOn(Date, "now");
    let fakeTime = 10_000;
    nowSpy.mockImplementation(() => fakeTime);

    const onIntentSpec = vi.fn();
    const onPivotSuggestions = vi.fn();

    try {
      const transport = {
        async *stream() {
          yield { event: "intent_spec" as const, data: { spec } };
          yield { event: "map_patch" as const, data: { partial: partial1 as never } };
          // Simulate >600ms delay between streaming patches — transaction MUST still guarantee 1-step Undo!
          fakeTime += 2_500;
          yield { event: "map_patch" as const, data: { partial: partial2 as never } };
          yield { event: "pivot_suggestions" as const, data: { suggestions: buildPivotSuggestions(spec, "en") } };
          yield { event: "done" as const, data: { summary: "Generated database selection matrix", appliedCount: 2 } };
        },
      };

      const res = await streamGenerateMindmap({
        adapter,
        sheetId: "s1",
        prompt: "Compare D1 and Turso",
        transport,
        tier: "pro",
        locale: "en",
        sourcePassages: [{ id: "src-1", sourceName: "PRD", sourceKind: "text", locator: "L1-L10", quote: "D1 runs at edge" }],
        onIntentSpec,
        onPivotSuggestions,
      });

      expect(onIntentSpec).toHaveBeenCalledTimes(1);
      expect(onPivotSuggestions).toHaveBeenCalledTimes(1);
      expect(res.intentSpec?.goalArchetype).toBe("decision_compare");
      expect(res.pivotSuggestions?.length).toBeGreaterThanOrEqual(3);
      expect(res.qualityReport?.score).toBeGreaterThanOrEqual(80);

      const sheet = adapter.getDocument().sheets[0];
      expect(sheet.structure).toBe("matrix");
      expect(adapter.getDocument().theme.paletteId).toBe("blueprint");
      expect(adapter.getDocument().theme.skeletonId).toBe("technical-elbow");
      expect(sheet.intent?.scenario).toBe("decision_compare");

      const first = sheet.rootTopic.children[0];
      expect(first.markers).toEqual(expect.arrayContaining(["priority:1", "star:gold"]));
      expect(first.note?.text).toContain("Native Workers binding");
      expect(richTextToPlainText(first.callout!.title)).toBe("Recommended");
      expect(first.edgeLabel).toBe("Native Edge");
      expect(first.properties).toEqual([
        { key: "Latency", value: "<20ms", kind: "text" },
        { key: "Score", value: "9/10", kind: "score" },
      ]);
      expect(first.task).toMatchObject({ status: "in_progress", priority: 1, owner: "Alice", progress: 60 });
      expect(first.provenance?.origin).toBe("source");
      expect(first.provenance?.citations?.[0].locator).toBe("L1-L10");
      expect(first.children[0].task?.status).toBe("blocked");

      expect(sheet.summaries).toHaveLength(1);
      expect(sheet.summaries[0].brace).toBe("bracket");
      expect(sheet.boundaries).toHaveLength(1);
      expect(sheet.boundaries[0].title).toBe("Primary Choice");
      expect(sheet.relationships).toHaveLength(1);
      expect(sheet.relationships[0]).toMatchObject({ semanticKind: "contradicts", arrow: "both", title: "Alternative to" });

      // Serialize context preserves persisted intent, decorations, properties, markers & callout
      const ctx = serializeAiContext(adapter.getDocument(), "s1", first.id, [first.id]);
      expect(ctx.intent?.scenario).toBe("decision_compare");
      expect(ctx.summaries).toHaveLength(1);
      expect(ctx.boundaries).toHaveLength(1);
      expect(ctx.relationships).toHaveLength(1);
      expect(ctx.outline.children?.[0].markers).toEqual(expect.arrayContaining(["priority:1"]));
      expect(ctx.outline.children?.[0].callout).toBe("Recommended");
      expect(ctx.outline.children?.[0].properties?.length).toBe(2);

      // Single Undo rolls back the entire >2.5s multi-patch generation cleanly!
      adapter.undo();
      const reverted = adapter.getDocument().sheets[0];
      expect(reverted.title).toBe("Untitled");
      expect(reverted.rootTopic.children).toHaveLength(0);
      expect(reverted.summaries).toHaveLength(0);
      expect(reverted.relationships).toHaveLength(0);
      expect(reverted.intent).toBeUndefined();
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("evaluates and repairs overlong titles, verbatim root questions, and strips fabricated URLs", () => {
    const spec = MindmapIntentSpecSchema.parse({
      topic: "新能源价格战复盘",
      goalSummary: "分析价格战成因与应对策略",
      inputKind: "question",
      goalArchetype: "root_cause",
      recommendedStructure: "fishbone",
      granularity: "standard",
      audienceAndTone: { tone: "analytical" },
      groundingPolicy: "web_verify",
      constraints: { targetBranchCount: 3, mustInclude: ["供应链"], includeTasks: true },
      ambiguity: { score: 0.2, assumptions: [] },
    });

    const rawPartial = {
      title: "请问你能帮我详细分析一下2026年新能源汽车价格战为什么会打得这么激烈吗？",
      root: {
        title: "请问你能帮我详细分析一下2026年新能源汽车价格战为什么会打得这么激烈吗？",
        children: [
          {
            title: "供应链垂直整合：头部车企自研电池与电驱系统大幅压低单车 BOM 成本并形成持续降价空间",
            origin: "source" as const,
            citations: [
              { id: "c1", sourceName: "Fake Site", sourceKind: "web" as const, url: "https://hallucinated.example/fake" },
              { id: "c2", sourceName: "Trusted Docs", sourceKind: "web" as const, url: "https://official.example/report" },
            ],
            children: [{ title: "核心要素" }],
          },
          { title: "渠道与金融补贴战" },
        ],
      },
    };

    const { repaired, report } = evaluateAndRepairGeneratedMap(
      rawPartial,
      spec,
      ["https://official.example/report"],
      [],
    );

    expect(repaired.root?.title).toBe("新能源价格战复盘");
    expect(repaired.root?.children?.[0]?.title?.length).toBeLessThanOrEqual(38);
    expect(repaired.root?.children?.[0]?.subtitle || repaired.root?.children?.[0]?.note).toContain("头部车企");
    expect(repaired.root?.children?.[0]?.citations).toHaveLength(1);
    expect(repaired.root?.children?.[0]?.citations?.[0]?.url).toBe("https://official.example/report");
    expect(report.strippedCitationCount).toBe(1);
    expect(report.boilerplateCount).toBe(1);
    expect(report.constraintCoverage.missing).toEqual(expect.arrayContaining(["branches=3 (got 2)", "includeTasks"]));
  });

  it("handles clarify and outline_draft SSE events cleanly without mutating the canvas", async () => {
    const doc = createDocument([createSheet("s1", "Blank", createTopic("root", "Blank"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const spec = MindmapIntentSpecSchema.parse({
      topic: "增长",
      goalSummary: "增长策略梳理",
      inputKind: "topic_seed",
      goalArchetype: "brainstorm_strategy",
      recommendedStructure: "mindmap",
      granularity: "standard",
      audienceAndTone: { tone: "creative" },
      groundingPolicy: "none",
      constraints: {},
      ambiguity: { score: 0.8, assumptions: [] },
      routeTier: "B",
    });

    const onClarify = vi.fn();
    const transport = createHttpAiTransport("/api/ai/stream", async () =>
      sseResponse([
        `event: clarify\ndata: ${JSON.stringify({
          spec,
          questions: [{ id: "goal", question: "你想聚焦哪个方向？", options: [{ id: "execution_plan", label: "落地计划" }, { id: "decision_compare", label: "方案对比" }] }],
          quotaCharged: false,
        })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "请选择方向", appliedCount: 0, awaitingInput: "clarify" })}\n\n`,
      ]),
    );

    const res = await executeRemoteAiStream({
      adapter,
      sheetId: "s1",
      transport,
      tier: "pro",
      intent: "generate_map",
      prompt: "增长",
      locale: "zh",
      onClarify,
    });

    expect(onClarify).toHaveBeenCalledTimes(1);
    expect(res.clarification?.quotaCharged).toBe(false);
    expect(res.appliedCount).toBe(0);
    expect(adapter.canUndo()).toBe(false);
  });

  it("sanitizes newly supported structures, palettes, skeletons, and decorations", () => {
    const sanitized = sanitizeAiMindmapPartial({
      title: "Architecture",
      recommendedStructure: "indented",
      recommendedPalette: "obsidian-gold",
      recommendedSkeleton: "editorial-underline",
      root: {
        title: "Architecture",
        markers: ["priority:1", "invalid marker!"],
        children: [{ title: "Core", task: { status: "in_progress", progress: 50 } }],
      },
      relationships: [
        { fromPath: "0-0", toPath: "0-0", title: "self loop ignored" },
        { fromPath: "0", toPath: "0-0", semanticKind: "depends", arrow: "end" },
      ],
    });
    expect(sanitized.recommendedStructure).toBe("indented");
    expect(sanitized.recommendedPalette).toBe("obsidian-gold");
    expect(sanitized.recommendedSkeleton).toBe("editorial-underline");
    expect(sanitized.root?.markers).toEqual(["priority:1"]);
    expect(sanitized.relationships).toHaveLength(1);
    expect(sanitized.relationships?.[0]?.semanticKind).toBe("depends");
  });

  it("reconciles markers without duplicating existing ones across repeated streaming frames", () => {
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const tree = { title: "Root", children: [{ title: "Item", markers: ["priority:1", "flag:red"] }] };
    reconcileStreamingTree(adapter, "s1", "root", tree, "mtest");
    reconcileStreamingTree(adapter, "s1", "root", tree, "mtest");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].markers).toEqual(["priority:1", "flag:red"]);
  });

  it("applies intentSpec recommendedStructure as fallback when map_patch omits it, and reconciles intentSpec when final layout differs", async () => {
    const doc = createDocument([createSheet("s1", "Untitled", createTopic("root", "Untitled"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const spec = MindmapIntentSpecSchema.parse({
      topic: "北京历史",
      goalSummary: "围绕「北京历史」构建知识学习与体系梳理",
      inputKind: "topic_seed",
      goalArchetype: "knowledge_study",
      recommendedStructure: "timeline",
      granularity: "standard",
      audienceAndTone: { tone: "pedagogical" },
      groundingPolicy: "none",
      constraints: { language: "Chinese" },
      ambiguity: {
        score: 0.2,
        assumptions: [{ key: "structure", label: "Layout", value: "timeline", alternatives: ["mindmap", "logic"] }],
      },
    });

    // Case 1: map_patch omits recommendedStructure -> falls back to intentSpec.recommendedStructure ("timeline")
    const transportOmitted = {
      async *stream() {
        yield { event: "intent_spec" as const, data: { spec } };
        yield {
          event: "map_patch" as const,
          data: { partial: { title: "北京历史", root: { title: "北京历史", children: [{ title: "先秦至辽" }] } } as never },
        };
        yield { event: "done" as const, data: { summary: "完成", appliedCount: 1 } };
      },
    };
    const res1 = await streamGenerateMindmap({
      adapter,
      sheetId: "s1",
      prompt: "北京历史",
      transport: transportOmitted,
      tier: "pro",
      locale: "zh",
    });
    expect(adapter.getDocument().sheets[0].structure).toBe("timeline");
    expect(res1.outcome?.stats.layoutChanged).toBe("timeline");
    expect(res1.intentSpec?.recommendedStructure).toBe("timeline");

    // Case 2: map_patch explicitly sets a different non-default structure -> returned intentSpec stays in sync with rendered layout
    const transportOverride = {
      async *stream() {
        yield { event: "intent_spec" as const, data: { spec } };
        yield {
          event: "map_patch" as const,
          data: {
            partial: {
              title: "北京历史",
              recommendedStructure: "logic",
              root: { title: "北京历史", children: [{ title: "先秦至辽" }] },
            } as never,
          },
        };
        yield { event: "done" as const, data: { summary: "完成", appliedCount: 1 } };
      },
    };
    const res2 = await streamGenerateMindmap({
      adapter,
      sheetId: "s1",
      prompt: "北京历史",
      transport: transportOverride,
      tier: "pro",
      locale: "zh",
    });
    expect(adapter.getDocument().sheets[0].structure).toBe("logic");
    expect(res2.intentSpec?.recommendedStructure).toBe("logic");
    expect(res2.intentSpec?.ambiguity.assumptions.find((a) => a.key === "structure")?.value).toBe("logic");
  });

  it("supports per-branch hybrid structures, diversityMetrics, setBranchStructure, and deepDive/diverge demo actions", async () => {
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root"))]);
    const adapter = new LocalImmerSyncAdapter(doc);

    const sanitized = sanitizeAiMindmapPartial({
      title: "Hybrid Strategy",
      recommendedStructure: "mindmap",
      root: {
        title: "Hybrid Strategy",
        structure: "timeline", // depth 0 ignored
        children: [
          {
            title: "Option Matrix",
            structure: "treeTable",
            properties: [{ key: "Cost", value: "$10/mo", kind: "text" }],
            note: "### Analysis\nDetailed breakdown.",
          },
          {
            title: "Execution Roadmap",
            structure: "timeline",
            callout: "Ship Q3",
            children: [{ title: "Milestone 1", task: "todo" }],
          },
          {
            title: "Key Risks & Blind Spots",
            structure: "fishbone",
            markers: ["flag:red"],
          },
        ],
      },
    });
    expect(sanitized.root?.structure).toBeUndefined();
    expect(sanitized.root?.children?.[0]?.structure).toBe("treeTable");
    expect(sanitized.root?.children?.[1]?.structure).toBe("timeline");
    expect(sanitized.root?.children?.[2]?.structure).toBe("fishbone");

    reconcileStreamingTree(adapter, "s1", "root", sanitized.root, "hyb");
    const branches = adapter.getDocument().sheets[0].rootTopic.children;
    expect(branches[0].structure).toBe("treeTable");
    expect(branches[1].structure).toBe("timeline");
    expect(branches[2].structure).toBe("fishbone");

    const { report } = evaluateAndRepairGeneratedMap(sanitized);
    expect(report.diversityMetrics?.hybridStructureCount).toBe(3);
    expect(report.diversityMetrics?.hasCounterpointOrRisk).toBe(true);
    expect(report.diversityMetrics?.notesCount).toBe(1);
    expect(report.diversityMetrics?.propertiesCount).toBe(1);
    expect(report.diversityMetrics?.diversityScore).toBeGreaterThanOrEqual(45);

    // setBranchStructure safe command updates branch override cleanly
    const cmdReport = applyAiCommandsDetailed(
      adapter,
      "s1",
      [{ kind: "setBranchStructure", targetTopicId: branches[0].id, structure: "matrix" }],
      "hyb-cmd",
      "en",
    );
    expect(cmdReport.appliedCount).toBe(1);
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].structure).toBe("matrix");

    // deepDive & diverge demo actions expand rich subtopics
    const deepRes = await runNodeAiActionDetailed(adapter, "s1", branches[0].id, "deepDive", "zh", { demo: true });
    expect(deepRes.appliedCount).toBe(3);
    const divRes = await runNodeAiActionDetailed(adapter, "s1", branches[1].id, "diverge", "en", { demo: true });
    expect(divRes.appliedCount).toBe(3);
  });

  it("attaches verified HTTPS search images via streaming tree and setImage op, while stripping fabricated image URLs", () => {
    const doc = createDocument([createSheet("s1", "Space", createTopic("root", "NASA"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const verifiedImg = "https://images-assets.nasa.gov/image/PIA12345/PIA12345~medium.jpg";
    const fakeImg = "https://fabricated.example.com/fake.png";

    const sanitized = sanitizeAiMindmapPartial({
      title: "Mars Mission",
      root: {
        title: "Mars Mission",
        image: { url: verifiedImg, sourceUrl: "https://www.nasa.gov/mars/", alt: "Mars Rover", pos: "top" },
        children: [
          {
            title: "Perseverance",
            image: { url: fakeImg, pos: "left" },
          },
        ],
      },
    });
    expect(sanitized.root?.image?.url).toBe(verifiedImg);
    expect(sanitized.root?.children?.[0]?.image?.url).toBe(fakeImg);

    const { repaired, report } = evaluateAndRepairGeneratedMap(
      sanitized,
      null,
      ["https://www.nasa.gov/mars/"],
      [],
      [verifiedImg],
    );
    expect(repaired.root?.image?.url).toBe(verifiedImg);
    expect(repaired.root?.children?.[0]?.image).toBeUndefined();
    expect(report.issues.some((i) => i.code === "UNVERIFIED_IMAGE_STRIPPED")).toBe(true);

    reconcileStreamingTree(adapter, "s1", "root", repaired.root, "img");
    const afterStream = adapter.getDocument();
    const rootTopic = afterStream.sheets[0].rootTopic;
    expect(rootTopic.image?.resourceId).toMatch(/^img-web-/);
    expect(afterStream.assets[rootTopic.image!.resourceId]?.externalUrl).toBe(verifiedImg);
    expect(rootTopic.children[0].image).toBeUndefined();

    const setImgReport = applyAiCommandsDetailed(
      adapter,
      "s1",
      [{ kind: "setImage", targetTopicId: rootTopic.children[0].id, image: { url: verifiedImg, alt: "Mars", pos: "left" } }],
      "img-cmd",
      "en",
    );
    expect(setImgReport.appliedCount).toBe(1);
    const updatedChild = adapter.getDocument().sheets[0].rootTopic.children[0];
    expect(updatedChild.image?.pos).toBe("left");
    expect(adapter.getDocument().assets[updatedChild.image!.resourceId]?.externalUrl).toBe(verifiedImg);
  });

  it("supports progressive image enrichment arriving in a later media-search step + map_patch without disturbing existing nodes", async () => {
    const doc = createDocument([createSheet("s1", "Untitled", createTopic("root", "Untitled"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const verifiedImg = "https://images-assets.nasa.gov/image/PIA12345/PIA12345~medium.jpg";

    const skeletonPartial = {
      title: "Mars Mission",
      recommendedStructure: "mindmap" as const,
      root: {
        title: "Mars Mission",
        children: [
          { title: "Perseverance Rover" },
          { title: "Ingenuity Helicopter" },
        ],
      },
    };
    const enrichedPartial = {
      ...skeletonPartial,
      root: {
        ...skeletonPartial.root,
        image: { url: verifiedImg, sourceUrl: "https://www.nasa.gov/mars/", alt: "Mars Rover", pos: "top" as const },
      },
    };

    const transport = {
      async *stream() {
        yield {
          event: "step" as const,
          data: {
            id: "web-search",
            phase: "search" as const,
            status: "done" as const,
            title: "Web search completed",
            sources: [{ title: "NASA Mars", url: "https://www.nasa.gov/mars/" }],
          },
        };
        yield { event: "map_patch" as const, data: { partial: skeletonPartial } };
        yield {
          event: "step" as const,
          data: {
            id: "media-search",
            phase: "search" as const,
            status: "done" as const,
            title: "Media search completed",
            sources: [{ title: "Mars Photo", url: "https://www.nasa.gov/mars/", imageUrl: verifiedImg }],
          },
        };
        yield { event: "map_patch" as const, data: { partial: enrichedPartial } };
        yield { event: "done" as const, data: { summary: "Generated Mars Mission", appliedCount: 2 } };
      },
    };

    const res = await streamGenerateMindmap({
      adapter,
      sheetId: "s1",
      prompt: "Mars Mission",
      transport,
      tier: "pro",
      locale: "en",
    });

    const sheet = adapter.getDocument().sheets[0];
    expect(sheet.rootTopic.children.map((c) => richTextToPlainText(c.title))).toEqual([
      "Perseverance Rover",
      "Ingenuity Helicopter",
    ]);
    expect(sheet.rootTopic.image?.resourceId).toMatch(/^img-web-/);
    expect(adapter.getDocument().assets[sheet.rootTopic.image!.resourceId]?.externalUrl).toBe(verifiedImg);
    expect(res.qualityReport?.issues.some((i) => i.code === "UNVERIFIED_IMAGE_STRIPPED")).toBe(false);
    // Single-step Undo rolls back both skeleton and progressive image patch cleanly
    adapter.undo();
    expect(adapter.getDocument().sheets[0].rootTopic.children).toHaveLength(0);
    expect(adapter.getDocument().sheets[0].rootTopic.image).toBeUndefined();
  });

  it("trusts multiple search images emitted via step.images even when they share the same sourceUrl", async () => {
    const doc = createDocument([createSheet("s1", "Untitled", createTopic("root", "Untitled"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const img1 = "https://images-assets.nasa.gov/image/PIA12345/PIA12345~medium.jpg";
    const img2 = "https://images-assets.nasa.gov/image/PIA12346/PIA12346~medium.jpg";
    const pageUrl = "https://www.nasa.gov/mars/";

    const transport = {
      async *stream() {
        yield {
          event: "step" as const,
          data: {
            id: "web-search",
            phase: "search" as const,
            status: "done" as const,
            title: "Web search completed · 1 sources · 2 images",
            sources: [{ title: "NASA Mars", url: pageUrl, domain: "nasa.gov", imageUrl: img1 }],
            images: [
              { imageUrl: img1, sourceUrl: pageUrl, title: "Rover", domain: "images-assets.nasa.gov" },
              { imageUrl: img2, sourceUrl: pageUrl, title: "Horizon", domain: "images-assets.nasa.gov" },
            ],
          },
        };
        yield {
          event: "map_patch" as const,
          data: {
            partial: {
              title: "Mars Mission",
              root: {
                title: "Mars Mission",
                image: { url: img1, sourceUrl: pageUrl, alt: "Rover", pos: "top" },
                children: [
                  { title: "Surface", image: { url: img2, sourceUrl: pageUrl, alt: "Horizon", pos: "top" } },
                ],
              },
            } as never,
          },
        };
        yield { event: "done" as const, data: { summary: "Done", appliedCount: 1 } };
      },
    };

    const res = await streamGenerateMindmap({
      adapter,
      sheetId: "s1",
      prompt: "Mars Mission",
      transport,
      tier: "pro",
      locale: "en",
    });

    expect(res.qualityReport?.issues.some((i) => i.code === "UNVERIFIED_IMAGE_STRIPPED")).toBe(false);
    const finalDoc = adapter.getDocument();
    const rootTopic = finalDoc.sheets[0].rootTopic;
    const childTopic = rootTopic.children[0];
    expect(finalDoc.assets[rootTopic.image!.resourceId]?.externalUrl).toBe(img1);
    expect(finalDoc.assets[childTopic.image!.resourceId]?.externalUrl).toBe(img2);
  });

  it("accepts verified external image URLs longer than 512 characters end-to-end", () => {
    const doc = createDocument([createSheet("s1", "Gallery", createTopic("root", "Gallery"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const longSignedUrl = `https://cdn.example.com/photos/mars-rover.jpg?signature=${"a".repeat(640)}&expires=1999999999`;
    expect(longSignedUrl.length).toBeGreaterThan(680);

    const sanitized = sanitizeAiMindmapPartial({
      title: "Mars Gallery",
      root: {
        title: "Mars Gallery",
        image: { url: longSignedUrl, alt: "Signed Mars Photo", pos: "top" },
      },
    });
    expect(sanitized.root?.image?.url).toBe(longSignedUrl);

    const { repaired, report } = evaluateAndRepairGeneratedMap(
      sanitized,
      null,
      [],
      [],
      [longSignedUrl],
    );
    expect(repaired.root?.image?.url).toBe(longSignedUrl);
    expect(report.issues.some((i) => i.code === "UNVERIFIED_IMAGE_STRIPPED")).toBe(false);

    reconcileStreamingTree(adapter, "s1", "root", repaired.root, "long-img");
    const finalDoc = adapter.getDocument();
    const rootTopic = finalDoc.sheets[0].rootTopic;
    expect(finalDoc.assets[rootTopic.image!.resourceId]?.externalUrl).toBe(longSignedUrl);
  });

  it("computes depth and concreteness metrics and flags flat/vague non-executive maps", () => {
    const standardSpec = MindmapIntentSpecSchema.parse({
      topic: "Beijing 5-Day Itinerary",
      goalSummary: "Plan a concrete 5-day Beijing itinerary",
      inputKind: "topic_seed",
      goalArchetype: "execution_plan",
      recommendedStructure: "mindmap",
      granularity: "standard",
      audienceAndTone: { tone: "actionable" },
      groundingPolicy: "none",
      constraints: {},
      ambiguity: { score: 0.1, assumptions: [] },
    });

    // Flat, vague 1-level map with 8 generic nodes
    const shallowRes = evaluateAndRepairGeneratedMap(
      {
        title: "Beijing Trip",
        root: {
          title: "Beijing Trip",
          children: [
            { title: "Day 1" },
            { title: "Day 2" },
            { title: "Day 3" },
            { title: "Day 4" },
            { title: "Day 5" },
            { title: "Food" },
            { title: "Hotel" },
            { title: "Tips" },
          ],
        },
      },
      standardSpec,
    );
    expect(shallowRes.report.diversityMetrics?.maxDepth).toBe(1);
    expect(shallowRes.report.diversityMetrics?.avgLeafDepth).toBe(1);
    expect(shallowRes.report.diversityMetrics?.concreteNodeRatio).toBeLessThan(0.25);
    expect(shallowRes.report.issues.some((i) => i.code === "SHALLOW_DEPTH")).toBe(true);
    expect(shallowRes.report.issues.some((i) => i.code === "LOW_CONCRETENESS")).toBe(true);

    // Deep, concrete 3-level map with properties, notes, callouts, and numbers
    const deepRes = evaluateAndRepairGeneratedMap(
      {
        title: "Beijing 5-Day Itinerary",
        root: {
          title: "Beijing 5-Day Itinerary",
          children: [
            {
              title: "5-Day Core Route",
              structure: "timeline",
              children: [
                {
                  title: "Day 1: Forbidden City & Jingshan",
                  properties: [{ key: "Ticket", value: "60 CNY", kind: "number" }],
                  callout: "Book 7 days ahead at 20:00",
                  children: [
                    { title: "08:30 Meridian Gate Entry", subtitle: "Exit via Shenwumen by 14:30" },
                    { title: "15:00 Jingshan Sunset", note: "Climb Wanchun Pavilion for panoramic axis view (2 CNY ticket, 15 min walk)." },
                  ],
                },
              ],
            },
            {
              title: "Pitfalls & Contingencies",
              children: [
                { title: "Monday Closures", subtitle: "Forbidden City & National Museum closed Mondays" },
              ],
            },
          ],
        },
      },
      standardSpec,
    );
    expect(deepRes.report.diversityMetrics?.maxDepth).toBe(3);
    expect(deepRes.report.diversityMetrics?.avgLeafDepth).toBeGreaterThanOrEqual(2);
    expect(deepRes.report.diversityMetrics?.concreteNodeRatio).toBeGreaterThanOrEqual(0.6);
    expect(deepRes.report.issues.some((i) => i.code === "SHALLOW_DEPTH")).toBe(false);
    expect(deepRes.report.issues.some((i) => i.code === "LOW_CONCRETENESS")).toBe(false);
    expect(deepRes.report.diversityMetrics!.diversityScore).toBeGreaterThan(
      shallowRes.report.diversityMetrics!.diversityScore,
    );
  });

  it("coerces string & numeric task priorities, prunes stale repair fields, blocks homepage citation spoofing, and detects MECE duplicates & invalid decorations", () => {
    // 1. Rich task priority coercion on addChildren & streaming patch
    const doc = createDocument([createSheet("s1", "Tasks", createTopic("root", "Launch"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const cmdRes = applyAiCommandsDetailed(
      adapter,
      "s1",
      [
        {
          kind: "addChildren",
          targetTopicId: "root",
          items: [
            { title: "Run load test", task: { status: "in_progress", priority: 1, owner: "SRE", progress: 40 } },
            { title: "Freeze schema", task: "todo" },
          ],
        },
      ],
      "task-test",
      "en",
    );
    expect(cmdRes.appliedCount).toBe(2);
    const kids = adapter.getDocument().sheets[0].rootTopic.children;
    expect(kids[0].task).toMatchObject({ status: "in_progress", priority: 1, owner: "SRE", progress: 40 });
    expect(kids[1].task?.status).toBe("todo");

    // 2. pruneRemoved clears stale subtitle/callout/note removed during Stage 3 repair
    const pruneDoc = createDocument([createSheet("s1", "Prune", createTopic("root", "Launch"))]);
    const pruneAdapter = new LocalImmerSyncAdapter(pruneDoc);
    reconcileStreamingTree(
      pruneAdapter,
      "s1",
      "root",
      {
        title: "Launch",
        children: [{ title: "Run load test", subtitle: "Run load test", callout: "Old callout" }],
      },
      "prune-run",
    );
    expect(pruneAdapter.getDocument().sheets[0].rootTopic.children[0].callout).toBeDefined();
    reconcileStreamingTree(
      pruneAdapter,
      "s1",
      "root",
      {
        title: "Launch",
        children: [{ title: "Run load test" }],
      },
      "prune-run",
      { pruneRemoved: true },
    );
    expect(pruneAdapter.getDocument().sheets[0].rootTopic.children[0].subtitle).toBeUndefined();
    expect(pruneAdapter.getDocument().sheets[0].rootTopic.children[0].callout).toBeUndefined();

    // 3. Quality evaluator: blocks fabricated subpath under trusted homepage, strips title-echo subtitles,
    // detects duplicate sibling titles, unbalanced branches, and prunes invalid decorations
    const spec = MindmapIntentSpecSchema.parse({
      topic: "Edge Database Benchmark",
      goalSummary: "Compare edge databases with hard metrics",
      inputKind: "question",
      goalArchetype: "decision_compare",
      recommendedStructure: "treeTable",
      granularity: "standard",
      audienceAndTone: { tone: "analytical" },
      groundingPolicy: "web_verify",
      constraints: { includeMetrics: true },
      ambiguity: { score: 0.1, assumptions: [] },
    });

    const { repaired, report } = evaluateAndRepairGeneratedMap(
      {
        title: "Edge Database Benchmark",
        root: {
          title: "Edge Database Benchmark",
          children: [
            {
              title: "Cloudflare D1",
              subtitle: "Cloudflare D1",
              citations: [
                {
                  id: "c-spoof",
                  sourceName: "Cloudflare",
                  sourceKind: "search",
                  url: "https://cloudflare.com/fabricated-2026-report",
                },
                {
                  id: "c-subpath-spoof",
                  sourceName: "Cloudflare Unverified Subpath",
                  sourceKind: "search",
                  url: "https://developers.cloudflare.com/d1/unverified-subpath/",
                },
                {
                  id: "c-valid",
                  sourceName: "Cloudflare Docs",
                  sourceKind: "search",
                  url: "https://developers.cloudflare.com/d1/platform/limits/",
                },
              ],
              children: [
                { title: "Latency 12ms" },
                { title: "Latency 12ms" },
                { title: "Pricing $0.75/M reads" },
                { title: "Backup Time Travel" },
                { title: "Limit 10GB per DB" },
                { title: "Replication Read replicas" },
                { title: "SDK Workers binding" },
                { title: "CLI Wrangler D1" },
                { title: "Migration SQL files" },
              ],
            },
            {
              title: "Turso",
              children: [{ title: "Embedded replicas" }],
            },
            {
              title: "Neon",
            },
          ],
        },
        summaries: [
          { parentPath: "0", startIndex: 0, endIndex: 99, title: "Clamped summary" },
          { parentPath: "0-99", startIndex: 0, endIndex: 1, title: "Missing parent" },
        ],
        boundaries: [{ targetPath: "0-99", title: "Missing target" }],
        relationships: [{ fromPath: "0-0", toPath: "0-0", title: "Self" }],
      },
      spec,
      ["https://cloudflare.com/", "https://developers.cloudflare.com/d1/", "https://developers.cloudflare.com/d1/platform/limits/"],
      [],
    );

    expect(report.issues.some((i) => i.code === "TITLE_ECHO_SUBTITLE_STRIPPED")).toBe(true);
    expect(repaired.root?.children?.[0]?.subtitle).toBeUndefined();
    // Spoofed subpaths under root homepage "/" or unverified subpaths under "/d1/" must be stripped while exact verified URLs are kept
    expect(report.issues.some((i) => i.code === "FABRICATED_CITATION_STRIPPED")).toBe(true);
    expect(repaired.root?.children?.[0]?.citations?.map((c) => c?.id)).toEqual(["c-valid"]);
    // Duplicate sibling, unbalanced branch ratio, missing structured properties, and invalid decorations all caught
    expect(report.issues.some((i) => i.code === "DUPLICATE_SIBLING_TITLE")).toBe(true);
    expect(report.issues.some((i) => i.code === "UNBALANCED_BRANCHES")).toBe(true);
    expect(report.issues.some((i) => i.code === "MISSING_STRUCTURED_PROPERTIES")).toBe(true);
    expect(report.issues.some((i) => i.code === "INVALID_DECORATION_PRUNED")).toBe(true);
    // Valid parentPath summary is clamped to max valid child index (2), while missing parentPath is pruned
    expect(repaired.summaries).toHaveLength(1);
    expect(repaired.summaries?.[0]?.endIndex).toBe(2);
    expect(repaired.boundaries ?? []).toHaveLength(0);
    expect(repaired.relationships ?? []).toHaveLength(0);
  });

  it("serializes rich branch structure, taskMeta, citations, and summary/boundary details in serializeAiContext", () => {
    const richChild = createTopic("c1", "Core Milestone", {
      structure: "timeline",
      task: { status: "in_progress", priority: 1, owner: "Bob", startDate: "2026-04-01", dueDate: "2026-04-30", progress: 50 },
      note: { format: "markdown", text: "Detailed implementation notes explaining rollout gates and canary thresholds." },
      provenance: {
        origin: "source",
        citations: [{ id: "src-1", sourceName: "Spec.pdf", sourceKind: "pdf", locator: "p.4", url: "https://example.com/spec" }],
      },
    });
    const doc = createDocument([
      createSheet("s1", "Rich", createTopic("root", "Roadmap", { children: [richChild] }), {
        summaries: [{ id: "sum1", parentId: "root", startIndex: 0, endIndex: 0, brace: "bracket", topic: createTopic("st", "Q2 Summary", { note: { format: "markdown", text: "Key takeaway" } }) }],
        boundaries: [{ id: "b1", target: { kind: "range", parentId: "root", startIndex: 0, endIndex: 0 }, shape: "rounded", title: "Phase 1" }],
      }),
    ]);
    const ctx = serializeAiContext(doc, "s1", "c1", ["c1"], 4000);
    const childCtx = ctx.outline.children![0];
    expect(childCtx.structure).toBe("timeline");
    expect(childCtx.taskMeta).toEqual({ priority: 1, owner: "Bob", startDate: "2026-04-01", dueDate: "2026-04-30", progress: 50 });
    expect(childCtx.citations?.[0]?.sourceName).toBe("Spec.pdf");
    expect(ctx.summaries?.[0]).toMatchObject({ brace: "bracket", note: "Key takeaway" });
    expect(ctx.boundaries?.[0]).toMatchObject({ startIndex: 0, endIndex: 0, title: "Phase 1" });
  });

  it("retains full paragraph coverage for a 45-paragraph interview in extractSourcePassages and preserves image sourceUrl/alt on external attachments", () => {
    const paragraphs = Array.from({ length: 45 }, (_, idx) => {
      const n = idx + 1;
      return `Interview Segment ${n}: Respondent #${n} reported metric M${n}=${n * 2}% during onboarding step ${n}.`;
    });
    const passages = extractSourcePassages(paragraphs.join("\n\n"), {
      sourceName: "45-Paragraph User Interviews",
      sourceKind: "text",
      maxPassages: 24,
      maxQuoteChars: 600,
    });
    expect(passages.length).toBeGreaterThan(0);
    expect(passages.length).toBeLessThanOrEqual(24);
    const combinedQuotes = passages.map((p) => p.quote).join("\n");
    // Every single one of the 45 interview paragraphs should be retained without silent drops
    for (let n = 1; n <= 45; n++) {
      expect(combinedQuotes).toContain(`Interview Segment ${n}:`);
    }

    // Strict URL citation check rejects arbitrary same-domain subpaths and root-domain wildcards
    const strictEval = evaluateAndRepairGeneratedMap(
      {
        title: "Strict Citation",
        root: {
          title: "Strict Citation",
          children: [
            {
              title: "Domain wildcard attempt",
              citations: [{ id: "c1", sourceName: "Site", sourceKind: "web", url: "https://docs.example.com/fabricated-page" }],
            },
            {
              title: "Subpath attempt",
              citations: [{ id: "c2", sourceName: "Sub", sourceKind: "web", url: "https://api.example.com/v1/secret" }],
            },
            {
              title: "Exact match with hash",
              citations: [{ id: "c3", sourceName: "Exact", sourceKind: "web", url: "https://api.example.com/v1/#overview" }],
            },
          ],
        },
      },
      null,
      ["https://docs.example.com/", "https://api.example.com/v1"],
      [],
    );
    expect(strictEval.report.strippedCitationCount).toBe(2);
    expect(strictEval.repaired.root?.children?.[0]?.citations).toEqual([]);
    expect(strictEval.repaired.root?.children?.[1]?.citations).toEqual([]);
    expect(strictEval.repaired.root?.children?.[2]?.citations).toHaveLength(1);
  });
});
