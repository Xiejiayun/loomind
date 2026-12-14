import { describe, expect, it } from "vitest";
import { createDocument, createSheet, createTopic, LocalImmerSyncAdapter } from "@loomind/core";
import type { LanguageModelV1 } from "ai";
import { executeRemoteAiStream, streamGenerateMindmap } from "../src/actions.js";
import { prepareSourcePassages } from "../src/source-task.js";
import { createHttpAiTransport } from "../src/sse-transport.js";
import { applyAiProposalsBatch } from "../src/proposals.js";
import { sanitizeAiSafeCommands, type AiSourcePassageInput, type AiStreamEvent } from "../src/protocol.js";
import { evaluateAndRepairGeneratedMap } from "../src/quality.js";

const passage: AiSourcePassageInput = { id: "p1", sourceName: "Ledger", sourceKind: "text", quote: "number 42", locator: "L3" };
const wrong = { ...passage, quote: "invented number 99", sourceName: "Wrong", locator: "L98" };
const unknown = { ...wrong, id: "p2" };
const op = { kind: "setProvenance", targetTopicId: "root", origin: "source", citations: [wrong, unknown] } as const;
const createAdapter = () => new LocalImmerSyncAdapter(createDocument([createSheet("sheet", "Plan", createTopic("root", "Plan"))]));

describe("ordinary SDK generation with attached source passages", () => {
  it("rejects ambiguous IDs and invalid source-only edits before changing existing attribution", async () => {
    expect(() => prepareSourcePassages([passage, wrong])).toThrow("Duplicate passage ID");
    const adapter = createAdapter();
    adapter.applyCommand({ type: "topic/setProvenance", sheetId: "sheet", topicId: "root", provenance: { origin: "human" } });
    const result = await executeRemoteAiStream({
      adapter, sheetId: "sheet", tier: "pro", intent: "chat", prompt: "Edit", reviewMode: true,
      transport: { async *stream() {
        yield { event: "commands", data: { ops: [{ ...op, citations: [wrong] }, { kind: "setProvenance", targetTopicId: "root", origin: "source" }] } };
        yield { event: "done", data: { summary: "Ready", appliedCount: 0 } };
      } },
    });
    expect(result.proposals ?? []).toEqual([]);
    expect(adapter.getDocument().sheets[0].rootTopic.provenance).toEqual({ origin: "human" });
    const web = { ...passage, sourceKind: "web" as const };
    expect(sanitizeAiSafeCommands([op], { sourcePassages: [web], enforceGrounding: true })).toEqual([{ ...op, citations: [web] }]);
  });

  it("grounds the direct model in the same passages actually sent and only counts the final frame", async () => {
    const adapter = createAdapter();
    const previews: unknown[] = [];
    const model: LanguageModelV1 = {
      specificationVersion: "v1", provider: "fixture", modelId: "fixture", defaultObjectGenerationMode: "json",
      doGenerate: () => { throw new Error("Expected streaming"); },
      doStream: async ({ prompt }) => {
        expect(JSON.stringify(prompt)).toContain(passage.quote);
        const output = { title: "Totals", root: { title: "Totals", origin: "source", citations: [wrong, unknown] } };
        return { rawCall: { rawPrompt: prompt, rawSettings: {} }, stream: new ReadableStream({ start(controller) {
          controller.enqueue({ type: "text-delta", textDelta: JSON.stringify(output).slice(0, -1) });
          controller.enqueue({ type: "text-delta", textDelta: ',"summary":"Done"}' });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { promptTokens: 10, completionTokens: 30 } });
          controller.close();
        } }) };
      },
    };
    const result = await streamGenerateMindmap({ adapter, sheetId: "sheet", model, prompt: "Summarize", sourcePassages: [passage], onStep: (step) => previews.push(step) });
    expect(previews.length).toBeGreaterThan(0);
    expect(JSON.stringify(previews)).not.toContain("invented number 99");
    expect(adapter.getDocument().sheets[0].rootTopic.provenance?.citations).toEqual([passage]);
    expect(result.qualityReport?.strippedCitationCount).toBe(1);
    expect(result.qualityReport?.issues.some((issue) => issue.code === "CITATION_RESTORED")).toBe(true);
  });

  it.each([true, false])("preserves measured zeroes and marks malformed or legacy SSE summaries partial (valid=%s)", async (valid) => {
    const qualitySummary = { repairedCount: 3, strippedCitationCount: 2, medianTitleLength: 6, boilerplateCount: 0, checked: 4, satisfied: valid ? 3 : -1 };
    const frames = [
      ["map_patch", { partial: { root: { title: "Totals", citations: [passage] } }, qualityRepaired: true }],
      ["done", { summary: "Ready", qualityRepaired: true, qualityPassed: false, qualityScore: 71, missingConstraints: ["tasks"], qualitySummary }],
    ].map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    const transport = createHttpAiTransport("/api/ai/stream", async () => new Response(frames.join(""), { headers: { "Content-Type": "text/event-stream" } }));
    const result = await executeRemoteAiStream({
      adapter: createAdapter(), sheetId: "sheet", tier: "pro", intent: "generate_map", prompt: "Summarize", transport, sourcePassages: [passage],
    });
    expect(result.qualityReport).toMatchObject({ score: 71, passed: false, partial: !valid });
    if (valid) expect(result.qualityReport).toMatchObject({
      repairedCount: 3, strippedCitationCount: 2, medianTitleLength: 6, boilerplateCount: 0,
      constraintCoverage: { checked: 4, satisfied: 3, missing: ["tasks"] },
    });
  });

  it("distinguishes legacy partial quality data from measured zeros", async () => {
    const zero = { medianTitleLength: 0, checked: 0, satisfied: 0, repairedCount: 0, strippedCitationCount: 0, boilerplateCount: 0 };
    for (const qualitySummary of [undefined, zero]) {
      const result = await executeRemoteAiStream({
        adapter: createAdapter(), sheetId: "sheet", tier: "pro", intent: "generate_map", prompt: "Summarize",
        transport: { async *stream() {
          yield { event: "map_patch", data: { partial: { root: { title: "Totals" } }, qualityRepaired: true } };
          yield { event: "done", data: { summary: "Ready", appliedCount: 1, qualitySummary, qualityRepaired: true } };
        } },
      });
      expect(result.qualityReport).toMatchObject({ partial: !qualitySummary, repairedCount: 0, strippedCitationCount: 0 });
    }
  });

  it("repairs custom transport previews and final map even if the transport claims quality repair", async () => {
    const adapter = createAdapter();
    const previews: AiStreamEvent[] = [];
    const result = await executeRemoteAiStream({
      adapter, sheetId: "sheet", tier: "pro", intent: "generate_map", prompt: "Summarize", sourcePassages: [passage],
      onEvent: (event) => previews.push(event), transport: { async *stream() {
        yield { event: "map_patch", data: { qualityRepaired: true, partial: { root: { title: "Totals", origin: "source", citations: [wrong, unknown] } } } };
        yield { event: "done", data: { summary: "Ready", appliedCount: 1, qualityRepaired: true } };
      } },
    });
    expect(JSON.stringify(previews)).not.toContain("invented number 99");
    expect(adapter.getDocument().sheets[0].rootTopic.provenance?.citations).toEqual([passage]);
    expect(result.qualityReport?.strippedCitationCount).toBe(1);
  });

  it.each([false, true])("normalizes before application or review, review=%s", async (reviewMode) => {
    const adapter = createAdapter();
    const result = await executeRemoteAiStream({
      adapter, sheetId: "sheet", tier: "pro", intent: "chat", prompt: "Edit", sourcePassages: [passage], reviewMode,
      transport: { async *stream() {
        yield { event: "commands", data: { ops: [{ ...op, citations: [...op.citations] }] } };
        yield { event: "done", data: { summary: "Ready", appliedCount: 1 } };
      } },
    });
    if (reviewMode) {
      expect(adapter.getDocument().sheets[0].rootTopic.provenance).toBeUndefined();
      expect(JSON.stringify(result.proposals)).not.toContain("invented number 99");
      expect(applyAiProposalsBatch(adapter, result.proposals ?? []).outcomes.map((item) => item.status)).toEqual(["accepted"]);
    }
    expect(adapter.getDocument().sheets[0].rootTopic.provenance?.citations).toEqual([passage]);
  });

  it("treats an empty actual pool as authoritative, even when legacy ID lists are supplied", () => {
    const options = { enforceGrounding: true, allowedSourcePassageIds: ["p1"], sourcePassages: [] };
    expect(sanitizeAiSafeCommands([op], options)).toEqual([]);
    expect(sanitizeAiSafeCommands([op], { ...options, sourcePassages: [passage] })).toEqual([{ ...op, citations: [passage] }]);
    const check = evaluateAndRepairGeneratedMap({ root: { title: "Total", origin: "source", citations: [wrong, unknown] } }, undefined, [], ["p1"], [], []);
    expect(check.repaired.root).toMatchObject({ origin: "ai", citations: [] });
    expect(check.report.strippedCitationCount).toBe(2);
    expect(check.report.issues.some((item) => item.code === "FABRICATED_CITATION_STRIPPED")).toBe(true);
  });
});
