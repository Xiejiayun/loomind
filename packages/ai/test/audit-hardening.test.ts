import { describe, expect, it, vi } from "vitest";
import {
  createDocument,
  createSheet,
  createTopic,
  LocalImmerSyncAdapter,
  richTextToPlainText,
} from "@loomind/core";
import {
  AiClientError,
  AiSafeCommandSchema,
  AiTopicSchema,
  MAX_SSE_BUFFER_CHARS,
  applyAiCommandsDetailed,
  buildAiProposals,
  buildExternalImageAttachment,
  createHttpAiTransport,
  evaluateAndRepairGeneratedMap,
  executeRemoteAiStream,
  extractExplicitLanguageConstraint,
  parsePartialJson,
  parseSseStream,
  reconcileStreamingTree,
  runNodeAiActionDetailed,
  sanitizeAiSafeCommands,
  streamGenerateMindmap,
} from "../src/index.js";
import { createMemoryMcpBackend, createRemoteMcpBackend, LoomindMcpServer } from "../src/mcp/server.js";

function sseStreamFromChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
}

function sseResponse(blocks: string[]): Response {
  return new Response(sseStreamFromChunks(blocks), {
    status: 200,
    headers: { "Content-Type": "text/event-stream; charset=utf-8" },
  });
}

describe("Audit hardening: quality, stream-patcher, SSE, partial JSON, commands, intent & MCP", () => {
  it("blocks domain-prefix spoofing, URL-less web citations, ungrounded PDF citations, and clears stripped citations from live canvas", async () => {
    const partial = {
      title: "Security",
      root: {
        title: "Security",
        children: [
          {
            title: "Spoofed host",
            citations: [{ id: "w1", sourceName: "Evil", sourceKind: "web" as const, url: "https://official.example.evil.com/phish" }],
          },
          {
            title: "Reverse prefix",
            citations: [{ id: "w2", sourceName: "Short", sourceKind: "web" as const, url: "https://a.co" }],
          },
          {
            title: "URL-less web",
            citations: [{ id: "w3", sourceName: "No URL", sourceKind: "web" as const }],
          },
          {
            title: "Ungrounded PDF",
            citations: [{ id: "p1", sourceName: "Fake Report.pdf", sourceKind: "pdf" as const }],
          },
          {
            title: "Unverified same-domain subpath",
            citations: [{ id: "w4", sourceName: "Official Docs Subpath", sourceKind: "web" as const, url: "https://official.example/docs/guide" }],
          },
          {
            title: "Exact verified URL",
            citations: [{ id: "w5", sourceName: "Official Docs", sourceKind: "web" as const, url: "https://official.example/docs/#section" }],
          },
        ],
      },
    };

    const evaluated = evaluateAndRepairGeneratedMap(
      partial,
      null,
      ["https://official.example/docs", "https://a.co.evil.com/page"],
      [],
    );
    expect(evaluated.report.strippedCitationCount).toBe(5);
    expect(evaluated.repaired.root?.children?.[0]?.citations).toEqual([]);
    expect(evaluated.repaired.root?.children?.[0]?.origin).toBe("ai");
    expect(evaluated.repaired.root?.children?.[4]?.citations).toEqual([]);
    expect(evaluated.repaired.root?.children?.[5]?.citations).toHaveLength(1);

    // End-to-end canvas reconciliation: streaming node WITHOUT `origin` + fabricated citation
    // MUST have its citation cleared from the live canvas after Stage 3 repair!
    const doc = createDocument([createSheet("s1", "Map", createTopic("root", "Map"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const transport = createHttpAiTransport("/api/ai/stream", async () =>
      sseResponse([
        `event: map_patch\ndata: ${JSON.stringify({
          partial: {
            title: "Map",
            root: {
              title: "Map",
              children: [
                {
                  title: "Node A",
                  citations: [{ id: "c1", sourceName: "Fake", sourceKind: "web", url: "https://fake.example/x" }],
                },
              ],
            },
          },
        })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "Done", appliedCount: 1 })}\n\n`,
      ]),
    );

    const execRes = await executeRemoteAiStream({
      adapter,
      sheetId: "s1",
      transport,
      tier: "pro",
      intent: "generate_map",
      prompt: "Build map",
      locale: "en",
    });
    expect(execRes.qualityReport?.strippedCitationCount).toBe(1);
    const liveChild = adapter.getDocument().sheets[0].rootTopic.children[0];
    expect(liveChild.provenance?.citations ?? []).toEqual([]);
    expect(liveChild.provenance?.origin).toBe("ai");
  });

  it("batches reconcileStreamingTree commands into a single adapter dispatch per frame", () => {
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const spy = vi.spyOn(adapter, "applyCommand");

    reconcileStreamingTree(adapter, "s1", "root", {
      title: "Root",
      children: [
        { title: "B1", subtitle: "Sub1", labels: ["L1"], note: "Note 1", task: "todo" },
        { title: "B2", subtitle: "Sub2", labels: ["L2"], note: "Note 2", callout: "Call" },
      ],
    });

    // All mutations for the frame should be coalesced into ONE batch command dispatch
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][0].type).toBe("batch");
    expect(adapter.getDocument().sheets[0].rootTopic.children).toHaveLength(2);

    // External image attachments preserve sourceUrl and alt metadata safely
    const attached = buildExternalImageAttachment({
      url: "https://cdn.example.org/van-gogh-starry-night.jpg",
      sourceUrl: "https://www.moma.org/collection/works/79802",
      alt: "The Starry Night (1889)",
      pos: "top",
    });
    expect(attached?.asset.sourceUrl).toBe("https://www.moma.org/collection/works/79802");
    expect(attached?.asset.alt).toBe("The Starry Night (1889)");
    // Unsafe sourceUrl is dropped while keeping valid image URL
    const sanitized = buildExternalImageAttachment({
      url: "https://cdn.example.org/van-gogh-starry-night.jpg",
      sourceUrl: "javascript:alert(1)",
      alt: "Safe caption",
    });
    expect(sanitized?.asset.sourceUrl).toBeUndefined();
    expect(sanitized?.asset.alt).toBe("Safe caption");
  });

  it("validates SSE frames safely (never TypeError on data: null), handles standalone CR, and enforces buffer cap", async () => {
    // 1. Standalone \r line endings + data: null on error/map_patch/commands/done
    const stream = sseStreamFromChunks([
      "event: error\rdata: null\r\r",
      "event: map_patch\rdata: null\r\r",
      "event: commands\rdata: {\"ops\":\"bad\"}\r\r",
      "event: done\rdata: {\"summary\":\"OK\",\"appliedCount\":1}\r\r",
    ]);
    const events = [];
    for await (const ev of parseSseStream(stream)) events.push(ev);
    expect(events).toEqual([{ event: "done", data: { summary: "OK", appliedCount: 1 } }]);

    // 2. Bounded buffer enforcement
    const hugeChunk = `event: message_delta\ndata: ${"x".repeat(4000)}\n\n`;
    await expect(async () => {
      for await (const _ev of parseSseStream(sseStreamFromChunks([hugeChunk]), undefined, 1024)) {
        // consume
      }
    }).rejects.toMatchObject({ code: "UPSTREAM_ERROR" });

    // 3. createHttpAiTransport never throws TypeError on malformed error frame
    const badErrTransport = createHttpAiTransport("/api/ai/stream", async () =>
      sseResponse([
        "event: error\ndata: null\n\n",
        `event: error\ndata: ${JSON.stringify({ code: "RATE_LIMITED", message: "Slow down" })}\n\n`,
      ]),
    );
    await expect(async () => {
      for await (const _ev of badErrTransport.stream({ tier: "free", intent: "chat", prompt: "hi", locale: "en" })) {
        // consume
      }
    }).rejects.toBeInstanceOf(AiClientError);
  });

  it("hardens parsePartialJson, AiSafeCommandSchema, AiTopicSchema, demo abort, and extractExplicitLanguageConstraint", async () => {
    // 1. parsePartialJson preserves JSON containing markdown code fences inside string values
    const withFence = JSON.stringify({ title: "Docs", note: "```js\nconst x = 1;\n```" });
    expect(parsePartialJson(withFence)).toEqual({ title: "Docs", note: "```js\nconst x = 1;\n```" });

    // 2. parsePartialJson keeps final string element in streaming arrays (doesn't treat it as dangling object key)
    expect(parsePartialJson('{"labels":["alpha","be')).toEqual({ labels: ["alpha", "be"] });
    // Still drops dangling incomplete object key
    expect(parsePartialJson('{"title":"Hi","subt')).toEqual({ title: "Hi" });

    // 3. AiSafeCommandSchema rejects whitespace-only text fields and invalid setStyle enums
    expect(AiSafeCommandSchema.safeParse({ kind: "setNote", targetTopicId: "root", markdown: "   " }).success).toBe(false);
    expect(AiSafeCommandSchema.safeParse({ kind: "addChildren", targetTopicId: "root", items: [{ title: "  " }] }).success).toBe(false);
    expect(AiSafeCommandSchema.safeParse({ kind: "setStyle", structure: "bogus" }).success).toBe(false);

    // Even direct applyAiCommandsDetailed won't wipe an existing note on whitespace
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root", { note: { format: "markdown", text: "Keep me" } }))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const res = applyAiCommandsDetailed(adapter, "s1", [{ kind: "setNote", targetTopicId: "root", markdown: "   " }], "k", "en");
    expect(res.appliedCount).toBe(0);
    expect(adapter.getDocument().sheets[0].rootTopic.note?.text).toBe("Keep me");

    // buildAiProposals skips invalid style values cleanly
    const props = buildAiProposals(doc, "s1", [{ kind: "setStyle", structure: "bogus" as never }], "en");
    expect(props).toEqual([]);

    // AiTopicSchema aligns with AI_LIMITS (max 3 labels, 18 chars each, max 12 children)
    expect(AiTopicSchema.safeParse({ title: "X", labels: ["a", "b", "c", "d"] }).success).toBe(false);
    expect(AiTopicSchema.safeParse({ title: "X", labels: ["x".repeat(19)] }).success).toBe(false);

    // 4. Directional language constraints resolve to target language, not source language
    expect(extractExplicitLanguageConstraint("把英文版改成中文版")).toBe("Chinese");
    expect(extractExplicitLanguageConstraint("translate Chinese draft into English")).toBe("English");
    expect(extractExplicitLanguageConstraint("用英文重写这段中文内容")).toBe("English");

    // 5. Demo streamGenerateMindmap rejects with ABORTED when aborted
    const ac = new AbortController();
    ac.abort();
    await expect(
      streamGenerateMindmap({ adapter, sheetId: "s1", prompt: "Cloud Architecture", demo: true, locale: "en", signal: ac.signal }),
    ).rejects.toMatchObject({ code: "ABORTED" });

    // 6. runNodeAiActionDetailed forwards onStep cleanly
    const onStep = vi.fn();
    const transport = createHttpAiTransport("/api/ai/stream", async () =>
      sseResponse([
        `event: commands\ndata: ${JSON.stringify({ ops: [{ kind: "setTitle", targetTopicId: "root", title: "Renamed" }] })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "OK", appliedCount: 1 })}\n\n`,
      ]),
    );
    await runNodeAiActionDetailed(adapter, "s1", "root", "expand", "en", { transport, onStep });
    expect(richTextToPlainText(adapter.getDocument().sheets[0].rootTopic.title)).toBe("Renamed");
  });

  it("hardens LoomindMcpServer: JSON-RPC notifications return null, structure validated, threadId validated, and loomind_read_map omits base64 assets", async () => {
    const doc = createDocument([createSheet("s1", "Assets Map", createTopic("root", "Assets Map"))]);
    doc.assets = {
      "img-1": {
        resourceId: "img-1",
        mimeType: "image/png",
        dataBase64: "A".repeat(100_000),
        width: 100,
        height: 100,
        sha256: "0".repeat(64),
      },
    };
    const backend = createMemoryMcpBackend([
      { id: "m1", title: "Assets Map", revision: 1, updatedAt: new Date().toISOString(), document: doc, reviews: [] },
    ]);
    const server = new LoomindMcpServer(backend);

    // JSON-RPC 2.0 notification (no `id`) MUST return null
    expect(
      await server.handleRequest({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } }),
    ).toBeNull();

    // Invalid structure rejected on create_map
    const badCreate = await server.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "loomind_create_map", arguments: { title: "Bad", structure: "invalid-layout" } },
    });
    expect(badCreate?.error?.message).toContain("Invalid mindmap structure");

    // loomind_read_map omits raw base64 assets by default and strips dataBase64 even when includeDocument=true
    const readRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "loomind_read_map", arguments: { mapId: "m1" } },
    });
    const readText = (readRes?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(readText.length).toBeLessThan(2000);
    expect(readText).not.toContain("AAAA");

    const readFullRes = await server.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "loomind_read_map", arguments: { mapId: "m1", includeDocument: true } },
    });
    const readFullText = (readFullRes?.result as { content: Array<{ text: string }> }).content[0].text;
    expect(readFullText).not.toContain("AAAA");

    // Invalid threadId rejected on reply_review
    const badReply = await server.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "loomind_reply_review", arguments: { mapId: "m1", threadId: "not-a-num", body: "hi" } },
    });
    expect(badReply?.error?.message).toContain("Invalid review threadId");

    // Remote backend validates threadId before hitting fetch
    const remote = createRemoteMcpBackend({
      apiUrl: "https://loomind.example",
      apiToken: "tok",
      fetchImpl: vi.fn(),
    });
    await expect(remote.replyReview("m1", Number.NaN, "hi")).rejects.toThrow("Invalid review threadId");
  });

  it("sanitizes chat/node ops (nested children, priority coercion, grounded citations/images) and aligns SSE buffer cap", () => {
    expect(MAX_SSE_BUFFER_CHARS).toBe(1_048_576);

    const sanitized = sanitizeAiSafeCommands(
      [
        {
          kind: "addChildren",
          targetTopicId: "root",
          items: [
            {
              title: "A".repeat(160),
              subtitle: "B".repeat(260),
              labels: ["L1", "L2", "L3", "L4"],
              task: { status: "todo", priority: "high" },
              citations: [
                { id: "c-good", sourceName: "Official", sourceKind: "web", url: "https://docs.example.com/guide#top" },
                { id: "c-bad", sourceName: "Hallucinated", sourceKind: "web", url: "https://fake.example.com/404" },
                { id: "src-1", sourceName: "Notes", sourceKind: "text", locator: "L1-L3" },
                { id: "src-999", sourceName: "Missing", sourceKind: "pdf", locator: "p.9" },
              ],
              image: { url: "https://cdn.example.com/unverified.jpg", alt: "Unverified" },
              children: [
                {
                  title: "Nested Level 1",
                  image: { url: "https://cdn.example.com/verified.jpg", alt: "Verified" },
                  children: [
                    {
                      title: "Nested Level 2",
                      children: [{ title: "Too Deep Level 3" }],
                    },
                  ],
                },
              ],
            },
          ],
        },
        {
          kind: "setProvenance",
          targetTopicId: "root",
          origin: "source",
          citations: [
            { id: "c-spoof", sourceName: "Spoof", sourceKind: "web", url: "https://evil.example.com/x" },
          ],
        },
      ],
      {
        allowedCitationUrls: ["https://docs.example.com/guide"],
        allowedSourcePassageIds: ["src-1"],
        allowedImageUrls: ["https://cdn.example.com/verified.jpg"],
        enforceGrounding: true,
      },
    );

    expect(sanitized).toHaveLength(1);
    const addOp = sanitized[0];
    expect(addOp.kind).toBe("addChildren");
    if (addOp.kind !== "addChildren") throw new Error("expected addChildren");
    const firstItem = addOp.items[0];
    expect(firstItem.title.length).toBe(120);
    expect(firstItem.subtitle?.length).toBe(120);
    expect(firstItem.labels).toHaveLength(3);
    expect(firstItem.task).toEqual({ status: "todo", priority: 2 });
    expect(firstItem.citations?.map((c) => c.id)).toEqual(["c-good", "src-1"]);
    expect(firstItem.image).toBeUndefined();
    expect(firstItem.children?.[0]?.title).toBe("Nested Level 1");
    expect(firstItem.children?.[0]?.image?.url).toBe("https://cdn.example.com/verified.jpg");
    expect(firstItem.children?.[0]?.children?.[0]?.title).toBe("Nested Level 2");
    expect(firstItem.children?.[0]?.children?.[0]?.children).toBeUndefined();

    // Unverified `setProvenance` with only spoofed citations was dropped entirely (never corrupts target node);
    // valid `setProvenance` with verified citation passes cleanly.
    const verifiedProv = sanitizeAiSafeCommands(
      [
        {
          kind: "setProvenance",
          targetTopicId: "root",
          origin: "source",
          citations: [
            { id: "c-good", sourceName: "Official", sourceKind: "web", url: "https://docs.example.com/guide" },
          ],
        },
      ],
      {
        allowedCitationUrls: ["https://docs.example.com/guide"],
        enforceGrounding: true,
      },
    );
    expect(verifiedProv).toHaveLength(1);
    expect(verifiedProv[0]).toMatchObject({ kind: "setProvenance", origin: "source" });

    // applyAiCommandsDetailed applies nested addChildren atomically and counts all created nodes
    const doc = createDocument([createSheet("s1", "Root", createTopic("root", "Root"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const applySpy = vi.spyOn(adapter, "applyCommand");
    const applied = applyAiCommandsDetailed(adapter, "s1", [addOp], "nested-test", "en");
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(applied.addedNodes).toBe(3);
    const rootChildren = adapter.getDocument().sheets[0].rootTopic.children;
    expect(rootChildren).toHaveLength(1);
    expect(rootChildren[0].children).toHaveLength(1);
    expect(richTextToPlainText(rootChildren[0].children[0].title)).toBe("Nested Level 1");
    expect(rootChildren[0].children[0].children).toHaveLength(1);
    expect(richTextToPlainText(rootChildren[0].children[0].children[0].title)).toBe("Nested Level 2");
  });

  it("skips redundant client Stage 3 repair when Worker signals qualityRepaired and deduplicates unchanged branch steps across frames", async () => {
    const doc = createDocument([createSheet("s1", "Map", createTopic("root", "Map"))]);
    const adapter = new LocalImmerSyncAdapter(doc);
    const stepEvents: Array<{ id: string; title: string; count?: number }> = [];
    const transport = createHttpAiTransport("/api/ai/stream", async () =>
      sseResponse([
        `event: map_patch\ndata: ${JSON.stringify({
          partial: {
            title: "Cloud Architecture",
            root: {
              title: "Cloud Architecture",
              children: [
                { title: "Compute", children: [{ title: "Workers" }] },
              ],
            },
          },
        })}\n\n`,
        `event: map_patch\ndata: ${JSON.stringify({
          partial: {
            title: "Cloud Architecture",
            root: {
              title: "Cloud Architecture",
              children: [
                { title: "Compute", children: [{ title: "Workers" }] },
                { title: "Storage", children: [{ title: "D1" }] },
              ],
            },
          },
          qualityRepaired: true,
        })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ summary: "Cloud Architecture", appliedCount: 2, qualityRepaired: true })}\n\n`,
      ]),
    );

    const execRes = await executeRemoteAiStream({
      adapter,
      sheetId: "s1",
      intent: "generate_map",
      prompt: "Cloud Architecture",
      locale: "en",
      transport,
      tier: "pro",
      onEvent: (ev) => {
        if (ev.event === "step" && ev.data.id.startsWith("branch-")) {
          stepEvents.push({ id: ev.data.id, title: ev.data.title, count: ev.data.count });
        }
      },
    });

    expect(execRes.qualityReport).toMatchObject({ score: 100, passed: true, repairedCount: 0 });
    // "Compute" branch appeared unchanged in frame 1 & frame 2 -> emitted only ONCE instead of twice!
    const computeSteps = stepEvents.filter((s) => s.title.includes("Compute"));
    const storageSteps = stepEvents.filter((s) => s.title.includes("Storage"));
    expect(computeSteps).toHaveLength(1);
    expect(storageSteps).toHaveLength(1);
  });

  it("updates sheet.theme on setStyle when sheet.theme exists, persists intent + truncation in direct model path, and enforces full MCP contract", async () => {
    // 1. setStyle & proposals respect sheet.theme overrides
    const sheetWithTheme = createSheet("s-themed", "Themed", createTopic("root", "Themed"), {
      theme: { paletteId: "aurora", skeletonId: "classic-cards" },
    });
    const docThemed = createDocument([sheetWithTheme]);
    const themedAdapter = new LocalImmerSyncAdapter(docThemed);
    const props = buildAiProposals(
      docThemed,
      "s-themed",
      [{ kind: "setStyle", paletteId: "blueprint", skeletonId: "minimal-pill" }],
      "en",
    );
    expect(props).toHaveLength(1);
    const { applyAiProposalsBatch } = await import("../src/proposals.js");
    const propRes = applyAiProposalsBatch(themedAdapter, props, "style-prop", "en");
    expect(propRes.outcomes[0]?.status).toBe("accepted");
    expect(themedAdapter.getDocument().sheets[0].theme?.paletteId).toBe("blueprint");
    expect(themedAdapter.getDocument().sheets[0].theme?.skeletonId).toBe("minimal-pill");

    // 2. Direct LanguageModel path in streamGenerateMindmap reports NODE_LIMIT_TRUNCATED and persists confirmedIntentSpec
    const { MindmapIntentSpecSchema } = await import("../src/intent.js");
    const confirmedIntentSpec = MindmapIntentSpecSchema.parse({
      topic: "Large System",
      goalSummary: "Map 130 nodes",
      inputKind: "topic_seed",
      goalArchetype: "knowledge_study",
      recommendedStructure: "logic",
      recommendedDirection: "leftRight",
      granularity: "standard",
      audienceAndTone: { tone: "analytical" },
      groundingPolicy: "none",
      constraints: { language: "English" },
      ambiguity: { score: 0.1, assumptions: [] },
    });
    const overflowOutput = {
      title: "Large System",
      root: {
        title: "Large System",
        children: Array.from({ length: 12 }, (_, bi) => ({
          title: `Branch ${bi + 1}`,
          children: Array.from({ length: 12 }, (_, li) => ({ title: `Item ${bi + 1}.${li + 1}` })),
        })),
      },
      summary: "Generated overflow tree.",
    };
    const mockModel = {
      specificationVersion: "v1" as const,
      provider: "fixture",
      modelId: "fixture",
      defaultObjectGenerationMode: "json" as const,
      doGenerate: () => {
        throw new Error("Expected streaming");
      },
      doStream: async () => ({
        rawCall: { rawPrompt: null, rawSettings: {} },
        stream: new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text-delta", textDelta: JSON.stringify(overflowOutput) });
            controller.enqueue({ type: "finish", finishReason: "stop", usage: { promptTokens: 10, completionTokens: 50 } });
            controller.close();
          },
        }),
      }),
    };
    const directAdapter = new LocalImmerSyncAdapter(createDocument([createSheet("s1", "Init", createTopic("root", "Init"))]));
    const directRes = await streamGenerateMindmap({
      adapter: directAdapter,
      sheetId: "s1",
      prompt: "Build large system",
      locale: "en",
      model: mockModel,
      confirmedIntentSpec,
    });
    expect(directRes.qualityReport?.issues.some((i) => i.code === "NODE_LIMIT_TRUNCATED")).toBe(true);
    expect(directAdapter.getDocument().sheets[0].intent?.goal).toBe("Map 130 nodes");

    // 3. MCP server: 11 command kinds, >24 ops rejection, baseRevision If-Match header, and sheetId routing
    const multiSheetDoc = createDocument([
      createSheet("s1", "Sheet 1", createTopic("r1", "Root 1")),
      createSheet("s2", "Sheet 2", createTopic("r2", "Root 2")),
    ]);
    const memBackend = createMemoryMcpBackend([
      { id: "m-multi", title: "Multi", revision: 3, updatedAt: new Date().toISOString(), document: multiSheetDoc, reviews: [] },
    ]);
    const mcpServer = new LoomindMcpServer(memBackend);

    // Reject >24 ops explicitly instead of silently truncating
    const tooManyOps = Array.from({ length: 25 }, (_, i) => ({
      kind: "addChildren",
      targetTopicId: "r1",
      items: [{ title: `N${i}` }],
    }));
    const overLimitRes = await mcpServer.handleRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "loomind_apply_commands", arguments: { mapId: "m-multi", ops: tooManyOps } },
    });
    expect(overLimitRes?.error?.message).toContain("exceeds maximum of 24");

    // Apply setBranchStructure & setImage targeting sheet s2 with matching baseRevision
    const s2Apply = await mcpServer.handleRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "loomind_apply_commands",
        arguments: {
          mapId: "m-multi",
          sheetId: "s2",
          baseRevision: 3,
          ops: [
            { kind: "setBranchStructure", targetTopicId: "r2", structure: "fishbone" },
            { kind: "setImage", targetTopicId: "r2", image: { url: "https://cdn.example.com/pic.jpg", alt: "Pic" } },
          ],
        },
      },
    });
    expect(s2Apply?.error).toBeUndefined();
    const s2Read = await memBackend.readMap("m-multi", { sheetId: "s2" });
    expect(s2Read.revision).toBe(4);
    expect(s2Read.document.sheets[1].rootTopic.structure).toBe("fishbone");
    expect(s2Read.document.sheets[1].rootTopic.image).toBeDefined();

    // Remote backend sends If-Match header and sheetId in JSON body
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ revision: 5, appliedCount: 1, summary: "OK" }), { status: 200 }),
    );
    const remoteBackend = createRemoteMcpBackend({
      apiUrl: "https://loomind.example",
      apiToken: "secret",
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const remoteServer = new LoomindMcpServer(remoteBackend);
    await remoteServer.handleRequest({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "loomind_apply_commands",
        arguments: {
          mapId: "m-multi",
          baseRevision: 4,
          sheetId: "s2",
          ops: [{ kind: "setTitle", targetTopicId: "r2", title: "Updated Root 2" }],
        },
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0];
    expect(String(calledUrl)).toBe("https://loomind.example/api/v1/maps/m-multi/commands");
    expect((calledInit?.headers as Record<string, string>)["If-Match"]).toBe('"4"');
    expect(JSON.parse(String(calledInit?.body))).toMatchObject({ sheetId: "s2" });

    // 4. sourceTask provenance stamping batches into a single { type: "batch" } command instead of per-topic applyCommand
    const { LoroSyncAdapter } = await import("@loomind/core/loro");
    const sourceDoc = createDocument([createSheet("s-src", "Source Map", createTopic("root", "Source Map"))]);
    const loroAdapter = new LoroSyncAdapter(sourceDoc, 1n);
    const applySpy = vi.spyOn(loroAdapter, "applyCommand");
    const passages = [
      { id: "p-1", sourceName: "Doc", sourceKind: "text" as const, locator: "L1", quote: "Verified fact" },
    ];
    const sourceTask = {
      version: 1 as const,
      taskId: "t-batch",
      mapId: "m-batch",
      mode: "sources_only" as const,
      selectionHash: "a".repeat(64),
      sources: [{ sourceId: "src-1", versionId: "v1", displayName: "Doc", selectedPassageIds: ["p-1"], availablePassageCount: 1 }],
    };
    await executeRemoteAiStream({
      adapter: loroAdapter,
      sheetId: "s-src",
      tier: "pro",
      intent: "generate_map",
      prompt: "Summarize",
      sourceTask,
      sourcePassages: passages,
      transport: {
        async *stream() {
          yield {
            event: "map_patch",
            data: {
              partial: {
                root: {
                  title: "Decision",
                  children: Array.from({ length: 6 }, (_, idx) => ({
                    title: `Claim ${idx + 1}`,
                    ...(idx === 0 ? { origin: "source" as const, citations: [passages[0]] } : {}),
                    children: [{ title: `Detail ${idx + 1}.1` }, { title: `Detail ${idx + 1}.2` }],
                  })),
                },
              },
            },
          };
          yield { event: "done", data: { summary: "Done", appliedCount: 1 } };
        },
      },
    });
    const standaloneProvCalls = applySpy.mock.calls.filter(([cmd]) => cmd.type === "topic/setProvenance");
    expect(standaloneProvCalls).toHaveLength(0);
    const liveBranches = loroAdapter.getDocument().sheets[0].rootTopic.children;
    expect(liveBranches).toHaveLength(6);
    expect(liveBranches.every((c) => c.provenance?.evidenceRequired === true)).toBe(true);
    expect(liveBranches.every((c) => c.children.every((sub) => sub.provenance?.evidenceRequired === true))).toBe(true);
  });
});
