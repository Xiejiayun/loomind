import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, LocalImmerSyncAdapter, richTextToPlainText } from "@loomind/core";
import {
  applyAiProposalItem,
  applyAiProposalsBatch,
  buildAiProposals,
  executeRemoteAiStream,
  runNodeAiActionDetailed,
  type AiStreamEvent,
  type AiTransport,
} from "../src/index.js";

describe("Phase 1 AI: Spatial Diff proposals & Red Team critique", () => {
  it("builds spatial proposals without mutating the document until explicitly accepted, and supports single-step undo", async () => {
    const doc = createDocument([
      createSheet("s1", "Strategy", createTopic("root", "Strategy", {
        children: [createTopic("b1", "Growth")],
      })),
    ]);
    const adapter = new LocalImmerSyncAdapter(doc);

    const transport: AiTransport = {
      async *stream(): AsyncIterable<AiStreamEvent> {
        yield {
          event: "commands",
          data: {
            ops: [
              { kind: "setTitle", targetTopicId: "b1", title: "Growth Engine" },
              {
                kind: "addChildren",
                targetTopicId: "b1",
                items: [
                  {
                    title: "MCP Distribution",
                    labels: ["Moat"],
                    origin: "ai",
                    citations: [{ id: "c1", sourceName: "Blueprint", sourceKind: "text", locator: "L1-L10" }],
                  },
                ],
              },
            ],
          },
        };
        yield { event: "done", data: { summary: "Proposed 2 updates", appliedCount: 2 } };
      },
    };

    const result = await executeRemoteAiStream({
      adapter,
      sheetId: "s1",
      transport,
      tier: "pro",
      intent: "chat",
      prompt: "Upgrade the Growth branch",
      targetTopicId: "b1",
      reviewMode: true,
      locale: "en",
    });

    // Document must NOT be mutated while in reviewMode
    expect(result.appliedCount).toBe(0);
    expect(result.proposals).toHaveLength(2);
    expect(richTextToPlainText(adapter.getDocument().sheets[0].rootTopic.children[0].title)).toBe("Growth");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toHaveLength(0);

    // Accept only the first proposal
    applyAiProposalItem(adapter, result.proposals![0]);
    expect(richTextToPlainText(adapter.getDocument().sheets[0].rootTopic.children[0].title)).toBe("Growth Engine");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toHaveLength(0);

    // Accept remaining via batch and verify provenance attached
    const remaining = [{ ...result.proposals![1], status: "pending" as const }];
    applyAiProposalsBatch(adapter, remaining, "batch-test");
    const addedChild = adapter.getDocument().sheets[0].rootTopic.children[0].children[0];
    expect(richTextToPlainText(addedChild.title)).toBe("MCP Distribution");
    expect(addedChild.provenance?.origin).toBe("ai");
    expect(addedChild.provenance?.citations?.[0].locator).toBe("L1-L10");

    // Undo restores prior state
    adapter.undo();
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toHaveLength(0);
  });

  it("supports buildAiProposals directly and Red Team critique action in demo mode", async () => {
    const doc = createDocument([createSheet("s1", "Plan", createTopic("root", "Launch Plan"))]);
    const proposals = buildAiProposals(doc, "s1", [
      { kind: "addChildren", targetTopicId: "root", items: [{ title: "Risk Audit" }] },
    ], "en");
    expect(proposals).toHaveLength(1);
    expect(proposals[0].kind).toBe("add");
    expect(proposals[0].previewItems?.[0].title).toBe("Risk Audit");

    const adapter = new LocalImmerSyncAdapter(doc);
    const critique = await runNodeAiActionDetailed(adapter, "s1", "root", "critique", "en", { demo: true });
    expect(critique.appliedCount).toBe(3);
    expect(adapter.getDocument().sheets[0].rootTopic.children).toHaveLength(3);
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].provenance?.origin).toBe("ai");
  });
});
