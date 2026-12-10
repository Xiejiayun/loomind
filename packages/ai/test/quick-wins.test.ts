import { describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  LocalImmerSyncAdapter,
  richTextToPlainText,
  type MindmapCommand,
} from "@loomind/core";
import {
  applyAiCommandsDetailed,
  executeRemoteAiStream,
} from "../src/actions.js";
import {
  applyStreamingDecorations,
  reconcileStreamingTree,
} from "../src/stream-patcher.js";
import {
  extractDeterministicConstraints,
  extractExplicitLanguageConstraint,
  MindmapIntentSpecSchema,
  resolveContentLocale,
} from "../src/intent.js";
import { evaluateAndRepairGeneratedMap } from "../src/quality.js";
import { verifyNumericGrounding } from "../src/pitch/verifier.js";
import {
  createMemoryMcpBackend,
  LOOMIND_MCP_TOOLS,
  LoomindMcpServer,
  type LoomindMcpBackend,
} from "../src/mcp/server.js";
import { type AiTransport } from "../src/protocol.js";

describe("packages/ai quick wins", () => {
  it("batches applyAiCommandsDetailed addChildren + setStyle into single batch adapter dispatches", () => {
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const seenCommands: MindmapCommand[] = [];
    const origApply = adapter.applyCommand.bind(adapter);
    adapter.applyCommand = ((cmd: MindmapCommand, opts?: Parameters<typeof origApply>[1]) => {
      seenCommands.push(cmd);
      return origApply(cmd, opts);
    }) as typeof adapter.applyCommand;

    const report = applyAiCommandsDetailed(
      adapter,
      "s1",
      [
        {
          kind: "addChildren",
          targetTopicId: "root",
          items: [
            {
              title: "Alpha",
              subtitle: "First item",
              labels: ["Core"],
              markers: ["priority:1", "flag:red"],
              note: "Detailed markdown note",
              callout: "Important!",
              edgeLabel: "drives",
              properties: [{ key: "Owner", value: "Alice" }],
              task: "todo",
              origin: "ai",
            },
            {
              title: "Beta",
              labels: ["Next"],
              task: "in_progress",
            },
          ],
        },
        {
          kind: "setStyle",
          structure: "timeline",
          paletteId: "aurora",
          skeletonId: "editorial-underline",
        },
      ],
      "batch-test",
      "en",
    );

    expect(report.addedNodes).toBe(2);
    expect(report.layoutChanged).toBe("timeline");
    expect(report.paletteChanged).toBe("aurora");
    expect(seenCommands).toHaveLength(2);
    expect(seenCommands[0].type).toBe("batch");
    expect(seenCommands[1].type).toBe("batch");

    const sheet = adapter.getDocument().sheets[0];
    expect(sheet.structure).toBe("timeline");
    expect(sheet.rootTopic.children).toHaveLength(2);
    const alpha = sheet.rootTopic.children[0];
    expect(richTextToPlainText(alpha.title)).toBe("Alpha");
    expect(alpha.subtitle).toBe("First item");
    expect(alpha.labels).toEqual(["Core"]);
    expect(alpha.markers).toEqual(["priority:1", "flag:red"]);
    expect(alpha.note?.text).toBe("Detailed markdown note");
    expect(richTextToPlainText(alpha.callout!.title)).toBe("Important!");
    expect(alpha.edgeLabel).toBe("drives");
    expect(alpha.properties).toEqual([{ key: "Owner", value: "Alice" }]);
    expect(alpha.task?.status).toBe("todo");
  });

  it("executeRemoteAiStream applies intentSpec.recommendedDirection and uses evaluated.repaired for decorations", async () => {
    const doc = createDocument([createSheet("s1", "Untitled", createTopic("root", "Untitled"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const spec = MindmapIntentSpecSchema.parse({
      topic: "Architecture Review",
      goalSummary: "Map architecture trade-offs",
      inputKind: "topic_seed",
      goalArchetype: "knowledge_study",
      recommendedStructure: "logic",
      recommendedDirection: "rightLeft",
      granularity: "standard",
      audienceAndTone: { tone: "analytical" },
      groundingPolicy: "none",
      constraints: { language: "English" },
      ambiguity: { score: 0.1, assumptions: [] },
    });

    const transport: AiTransport = {
      async *stream() {
        yield { event: "intent_spec", data: { spec } };
        yield {
          event: "map_patch",
          data: {
            partial: {
              title: "Architecture Review",
              root: {
                title: "Architecture Review",
                children: [
                  { title: "Storage Layer" },
                  { title: "Compute Layer" },
                ],
              },
              relationships: [
                { fromPath: "0-0", toPath: "0-1", title: "feeds", semanticKind: "depends", arrow: "end" },
                { fromPath: "0-0", toPath: "0-0", title: "self loop dropped" },
                { fromPath: "0-0", toPath: "0-99", title: "dangling path dropped" },
              ],
            } as never,
          },
        };
        yield { event: "done", data: { summary: "Done", appliedCount: 1 } };
      },
    };

    await executeRemoteAiStream({
      adapter,
      sheetId: "s1",
      transport,
      tier: "pro",
      intent: "generate_map",
      prompt: "Architecture Review",
      locale: "en",
    });

    const sheet = adapter.getDocument().sheets[0];
    expect(sheet.structure).toBe("logic");
    expect(sheet.direction).toBe("rightLeft");
    expect(sheet.relationships).toHaveLength(1);
    expect(sheet.relationships[0].title).toBe("feeds");
  });

  it("applyStreamingDecorations raises default relationship cap to 8 and honors custom maxRelationships", () => {
    const children = Array.from({ length: 10 }, (_, idx) => createTopic(`t-${idx}`, `Node ${idx}`));
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root", { children }))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const pathToTopicId = new Map<string, string>([["0", "root"]]);
    for (let i = 0; i < 10; i++) pathToTopicId.set(`0-${i}`, `t-${i}`);

    const relationships = Array.from({ length: 10 }, (_, idx) => ({
      fromPath: `0-${idx}`,
      toPath: `0-${(idx + 1) % 10}`,
      title: `rel-${idx}`,
      arrow: "end" as const,
    }));

    const appliedDefault = applyStreamingDecorations(adapter, "s1", pathToTopicId, { relationships });
    expect(appliedDefault).toBe(8);
    expect(adapter.getDocument().sheets[0].relationships).toHaveLength(8);

    const doc2 = createDocument([createSheet("s1", "Root", createTopic("root", "Root", { children }))]);
    const adapter2 = new LocalImmerSyncAdapter(doc2);
    const appliedCustom = applyStreamingDecorations(
      adapter2,
      "s1",
      pathToTopicId,
      { relationships },
      { maxRelationships: 4 },
    );
    expect(appliedCustom).toBe(4);
    expect(adapter2.getDocument().sheets[0].relationships).toHaveLength(4);
  });

  it("reconcileStreamingTree guards callout ID length <= 64 and reconciles removed markers cleanly", () => {
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const longPrefix = "a".repeat(52);

    reconcileStreamingTree(
      adapter,
      "s1",
      "root",
      {
        title: "Root",
        children: [
          {
            title: "Child",
            callout: "Watch out",
            markers: ["priority:1", "flag:red", "star:gold"],
          },
        ],
      },
      longPrefix,
    );

    let child = adapter.getDocument().sheets[0].rootTopic.children[0];
    expect(child.callout?.id).toBeTruthy();
    expect(child.callout!.id.length).toBeLessThanOrEqual(64);
    expect(child.markers).toEqual(["priority:1", "flag:red", "star:gold"]);

    // Frame 2: remove flag:red, change priority:1 -> priority:2, keep star:gold
    reconcileStreamingTree(
      adapter,
      "s1",
      "root",
      {
        title: "Root",
        children: [
          {
            title: "Child",
            callout: "Watch out",
            markers: ["priority:2", "star:gold"],
          },
        ],
      },
      longPrefix,
    );

    child = adapter.getDocument().sheets[0].rootTopic.children[0];
    expect(child.markers).toEqual(["star:gold", "priority:2"]);

    // Frame 3: remove all remaining markers (even when omitted after sanitize)
    reconcileStreamingTree(
      adapter,
      "s1",
      "root",
      {
        title: "Root",
        children: [
          {
            title: "Child",
            callout: "Watch out",
          },
        ],
      },
      longPrefix,
    );

    child = adapter.getDocument().sheets[0].rootTopic.children[0];
    expect(child.markers).toBeUndefined();
  });

  it("verifyNumericGrounding supports scale-equivalent numbers while preserving anti-inflation guards", () => {
    // Plain counts & magnitudes across CJK/EN scale units (both directions)
    expect(verifyNumericGrounding("Reached 1.5万 active users", "Survey recorded 15,000 active users.").grounded).toBe(true);
    expect(verifyNumericGrounding("Reached 15k active users", "Survey recorded 15,000 active users.").grounded).toBe(true);
    expect(verifyNumericGrounding("Reached 15,000 active users", "We reached 1.5万 users last month.").grounded).toBe(true);
    expect(verifyNumericGrounding("Reached 15,000 active users", "We reached 15k users last month.").grounded).toBe(true);
    expect(verifyNumericGrounding("Volume hit 1.5M events", "Logs captured 1,500,000 events.").grounded).toBe(true);
    expect(verifyNumericGrounding("Volume hit 150万 events", "Logs captured 1.5 million events.").grounded).toBe(true);

    // Currency scale-equivalence (both directions)
    expect(verifyNumericGrounding("ARR reached $1.5M", "Annual revenue totaled $1,500,000.").grounded).toBe(true);
    expect(verifyNumericGrounding("ARR reached $1,500,000", "Annual revenue totaled $1.5M.").grounded).toBe(true);
    expect(verifyNumericGrounding("Budget ¥20万", "Approved budget is ¥200,000.").grounded).toBe(true);
    expect(verifyNumericGrounding("Budget ¥200,000", "Approved budget is 20万元.").grounded).toBe(true);

    // Guardrails: currency scale inflation & currency/count mismatch MUST remain rejected
    expect(verifyNumericGrounding("Raised $500M", "Seed budget was $500.").grounded).toBe(false);
    expect(verifyNumericGrounding("Served 15k users", "Quarterly spend was $15,000.").grounded).toBe(false);
    expect(verifyNumericGrounding("Spent $15k", "Platform has 15,000 users.").grounded).toBe(false);
    expect(verifyNumericGrounding("Volume hit 5k requests", "Baseline latency was 5ms.").grounded).toBe(false);
  });

  it("supports all 10 locales in intent extraction, locale resolution, language match, and negative exclude constraints", () => {
    expect(extractExplicitLanguageConstraint("Generate a roadmap in Japanese")).toBe("Japanese");
    expect(extractExplicitLanguageConstraint("한국어로 정리해줘")).toBe("Korean");
    expect(extractExplicitLanguageConstraint("Ответь на русском языке")).toBe("Russian");
    expect(extractExplicitLanguageConstraint("Escreva em português")).toBe("Portuguese");
    expect(extractExplicitLanguageConstraint("請用繁體中文生成")).toBe("Traditional Chinese");
    expect(extractExplicitLanguageConstraint("Bitte auf Deutsch erstellen")).toBe("German");
    expect(extractExplicitLanguageConstraint("Rédige en français")).toBe("French");
    expect(extractExplicitLanguageConstraint("Responder en español")).toBe("Spanish");

    expect(resolveContentLocale({ topic: "日本語の学習ロードマップ" }, "en")).toBe("ja");
    expect(resolveContentLocale({ topic: "한국어 학습 계획" }, "en")).toBe("ko");
    expect(resolveContentLocale({ topic: "Архитектура распределённых систем" }, "en")).toBe("ru");
    expect(resolveContentLocale({ topic: "Plano estratégico de crescimento", constraints: { language: "Portuguese" } }, "en")).toBe("pt");
    expect(resolveContentLocale({ topic: "繁體中文產品架構與設計規劃", constraints: { language: "Traditional Chinese" } }, "en")).toBe("zh-TW");

    const constraintsEn = extractDeterministicConstraints("Plan a 4 branches SaaS GTM strategy, excluding crypto and hardware");
    expect(constraintsEn.targetBranchCount).toBe(4);
    expect(constraintsEn.exclude).toEqual(expect.arrayContaining(["crypto", "hardware"]));

    const constraintsZh = extractDeterministicConstraints("规划产品架构，必须包含安全与性能，不要包含区块链、广告");
    expect(constraintsZh.mustInclude).toEqual(expect.arrayContaining(["安全", "性能"]));
    expect(constraintsZh.exclude).toEqual(expect.arrayContaining(["区块链", "广告"]));

    // Language match across non-EN/ZH locales + EXCLUDED_TERM_PRESENT detection
    const jaSpec = MindmapIntentSpecSchema.parse({
      topic: "クラウド設計",
      goalSummary: "クラウド設計の整理",
      inputKind: "topic_seed",
      goalArchetype: "knowledge_study",
      recommendedStructure: "mindmap",
      granularity: "standard",
      audienceAndTone: { tone: "analytical" },
      groundingPolicy: "none",
      constraints: { language: "Japanese", exclude: ["レガシー"] },
      ambiguity: { score: 0.1, assumptions: [] },
    });

    const badJaEval = evaluateAndRepairGeneratedMap(
      {
        title: "Cloud Architecture",
        root: {
          title: "Cloud Architecture",
          children: [
            { title: "Compute Services" },
            { title: "Storage Layer" },
            { title: "Networking Stack" },
            { title: "Security Policies" },
          ],
        },
      },
      jaSpec,
    );
    expect(badJaEval.report.issues.some((i) => i.code === "LANGUAGE_MISMATCH")).toBe(true);

    const jaWithExcluded = evaluateAndRepairGeneratedMap(
      {
        title: "クラウド設計",
        root: {
          title: "クラウド設計",
          children: [
            { title: "コンピュート基盤" },
            { title: "ストレージ戦略" },
            { title: "レガシー移行計画" },
            { title: "セキュリティ対策" },
          ],
        },
      },
      jaSpec,
    );
    expect(jaWithExcluded.report.issues.some((i) => i.code === "LANGUAGE_MISMATCH")).toBe(false);
    expect(jaWithExcluded.report.issues.some((i) => i.code === "EXCLUDED_TERM_PRESENT")).toBe(true);
  });

  it("MCP server exposes enriched apply_commands schema, validates ops before backend call, guards empty strings, and exports briefs", async () => {
    const applyTool = LOOMIND_MCP_TOOLS.find((t) => t.name === "loomind_apply_commands");
    expect(applyTool).toBeDefined();
    const opsSchema = (applyTool!.inputSchema as unknown as { properties: { ops: { items: { properties: { kind: { enum: readonly string[] } } } } } }).properties.ops;
    expect(opsSchema.items.properties.kind.enum).toEqual(
      expect.arrayContaining(["addChildren", "setTitle", "setNote", "setProperties", "setProvenance", "setStyle"]),
    );

    const exportBriefTool = LOOMIND_MCP_TOOLS.find((t) => t.name === "loomind_export_brief");
    expect(exportBriefTool).toBeDefined();

    const memoryBackend = createMemoryMcpBackend();
    const applySpy = vi.spyOn(memoryBackend, "applyCommands");
    const wrappedBackend: LoomindMcpBackend = {
      listMaps: () => memoryBackend.listMaps(),
      readMap: (id) => memoryBackend.readMap(id),
      createMap: (input) => memoryBackend.createMap(input),
      applyCommands: (id, ops) => memoryBackend.applyCommands(id, ops),
      readReviews: (id) => memoryBackend.readReviews(id),
      replyReview: (id, tid, body) => memoryBackend.replyReview(id, tid, body),
      searchKnowledge: (q, lim) => memoryBackend.searchKnowledge(q, lim),
    };
    const server = new LoomindMcpServer(wrappedBackend);

    const created = await memoryBackend.createMap({
      title: "Launch Plan",
      outlineMarkdown: "# Launch Plan\n- Scope\n  - [ ] Ship v1\n- Risks",
    });

    // Invalid ops rejected BEFORE hitting backend.applyCommands
    const badOpsRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "loomind_apply_commands",
        arguments: {
          mapId: created.id,
          ops: [{ kind: "addChildren", targetTopicId: "", items: [] }],
        },
      },
    });
    expect(badOpsRes?.error).toBeDefined();
    expect(badOpsRes?.error?.message).toContain("ops[0]");
    expect(applySpy).not.toHaveBeenCalled();

    // Empty mapId / query / body guards
    const emptyMapRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: { name: "loomind_read_map", arguments: { mapId: "   " } },
    });
    expect(emptyMapRes?.error?.message).toContain("Invalid mapId");

    const emptyQueryRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "loomind_search_knowledge", arguments: { query: "" } },
    });
    expect(emptyQueryRes?.error?.message).toContain("Invalid query");

    const emptyBodyRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "loomind_reply_review", arguments: { mapId: created.id, threadId: 1, body: "  " } },
    });
    expect(emptyBodyRes?.error?.message).toContain("Invalid body");

    // Read-only loomind_export_brief tool
    const briefRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: {
        name: "loomind_export_brief",
        arguments: { mapId: created.id, kind: "prd", locale: "en" },
      },
    });
    expect(briefRes?.error).toBeUndefined();
    const briefText = (briefRes?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(briefText).toContain("Launch Plan");
    expect(briefText).toContain("Ship v1");
  });
});
