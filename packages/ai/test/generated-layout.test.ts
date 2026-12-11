import { describe, expect, it } from "vitest";
import type { LanguageModelV1 } from "ai";
import { createDocument, LocalImmerSyncAdapter, type MindmapStructure } from "@loomind/core";
import {
  MindmapIntentSpecSchema,
  streamGenerateMindmap,
  type AiStreamEvent,
  type AiTransport,
  type StreamGenerateOptions,
} from "../src/index.js";

const spec = (structure: MindmapStructure) => MindmapIntentSpecSchema.parse({
  topic: "Monet's paintings",
  goalSummary: "Explore Monet's paintings",
  inputKind: "topic_seed",
  goalArchetype: "knowledge_study",
  recommendedStructure: structure,
  granularity: "standard",
  audienceAndTone: { tone: "pedagogical" },
  groundingPolicy: "none",
  ambiguity: { score: 0.2, assumptions: [{ key: "structure", value: structure }] },
});

function transportWithLayout(structure: MindmapStructure | undefined, onPatch?: () => void): AiTransport {
  return {
    async *stream(): AsyncGenerator<AiStreamEvent> {
      yield { event: "intent_spec", data: { spec: spec("mindmap") } };
      for (const children of [[{ title: "Water Lilies" }], [{ title: "Water Lilies" }, { title: "Haystacks" }]]) {
        yield { event: "map_patch", data: { partial: {
          title: "Monet's paintings",
          recommendedStructure: structure,
          root: { title: "Monet's paintings", children },
        } } };
        onPatch?.();
      }
      yield { event: "done", data: { summary: "Paintings organized", appliedCount: 3 } };
    },
  };
}

describe("generated map layout selection", () => {
  it.each(["timeline", "treeTable", "brace", "mindmap"] as const)("accepts automatic %s and saves the actual layout in the intent profile", async structure => {
    const doc = createDocument();
    const adapter = new LocalImmerSyncAdapter(doc);
    const result = await streamGenerateMindmap({
      adapter, sheetId: doc.activeSheetId, prompt: "Explore Monet's paintings", locale: "en",
      transport: transportWithLayout(structure),
    });
    expect(adapter.getDocument().sheets[0].structure).toBe(structure);
    expect(result.intentSpec?.recommendedStructure).toBe(structure);
    expect(result.intentSpec?.ambiguity.assumptions.find(item => item.key === "structure")?.value).toBe(structure);
    expect(result.outcome?.stats.layoutChanged).toBe(structure);
    adapter.undo();
    expect(adapter.getDocument().sheets[0]).toEqual(doc.sheets[0]);
  });

  const choices: [string, Partial<StreamGenerateOptions>, MindmapStructure][] = [
    ["manual selector", { userIntentHints: { structure: "treeTable" } }, "treeTable"],
    ["approved outline", { approvedOutline: { title: "Paintings", structure: "brace", granularity: "standard", branches: [{ id: "a", title: "Series" }, { id: "b", title: "Periods" }] } }, "brace"],
    ["steer over manual selector", { steer: { structure: "logic" }, userIntentHints: { structure: "treeTable" } }, "logic"],
    ["written instruction", { prompt: "Use a timeline to show Monet's artistic development" }, "timeline"],
    ["confirmed intent", { confirmedIntentSpec: spec("timeline") }, "timeline"],
  ];
  it.each(choices)("preserves the %s throughout conflicting streamed patches", async (_name, choices, expected) => {
    const doc = createDocument();
    const adapter = new LocalImmerSyncAdapter(doc);
    const observed: MindmapStructure[] = [];
    const result = await streamGenerateMindmap({
      adapter, sheetId: doc.activeSheetId, prompt: "Explore Monet's paintings", locale: "en",
      ...choices,
      transport: transportWithLayout("org", () => observed.push(adapter.getDocument().sheets[0].structure)),
    });
    expect(observed).toEqual([expected, expected]);
    expect(adapter.getDocument().sheets[0].structure).toBe(expected);
    expect(result.intentSpec?.recommendedStructure).toBe(expected);
  });

  it("uses an updated clarification instead of an outdated confirmed layout", async () => {
    const doc = createDocument();
    const adapter = new LocalImmerSyncAdapter(doc);
    const transport: AiTransport = {
      async *stream() {
        yield { event: "intent_spec", data: { spec: spec("treeTable") } };
        yield { event: "map_patch", data: { partial: { recommendedStructure: "mindmap", root: { title: "Paintings" } } } };
        yield { event: "done", data: { summary: "Done", appliedCount: 1 } };
      },
    };
    await streamGenerateMindmap({ adapter, sheetId: doc.activeSheetId, prompt: "Compare the paintings", confirmedIntentSpec: spec("mindmap"), clarificationAnswers: { goal: "decision_compare" }, transport });
    expect(adapter.getDocument().sheets[0].structure).toBe("treeTable");
  });

  it.each([undefined, "invalid" as MindmapStructure])("falls back to inferred chronology without an intent event or valid layout (%s)", async structure => {
    const doc = createDocument();
    const adapter = new LocalImmerSyncAdapter(doc);
    const transport: AiTransport = {
      async *stream() {
        yield { event: "map_patch", data: { partial: { recommendedStructure: structure, root: { title: "History of painting" } } } };
        yield { event: "done", data: { summary: "Done", appliedCount: 1 } };
      },
    };
    await streamGenerateMindmap({ adapter, sheetId: doc.activeSheetId, prompt: "History of painting", transport });
    expect(adapter.getDocument().sheets[0].structure).toBe("timeline");
  });

  it.each([
    { prompt: "Explore Monet's paintings", output: "treeTable", expected: "treeTable", manual: undefined, clarified: undefined },
    { prompt: "History of painting", output: undefined, expected: "timeline", manual: undefined, clarified: undefined },
    { prompt: "Explore Monet's paintings", output: "mindmap", expected: "treeTable", manual: "treeTable", clarified: undefined },
    { prompt: "Explore Monet's paintings", output: "mindmap", expected: "brace", manual: undefined, clarified: "brace" },
  ] as const)("applies $expected in the direct model path ($prompt, manual=$manual, clarified=$clarified)", async ({ prompt, output, expected, manual, clarified }) => {
    const doc = createDocument();
    const adapter = new LocalImmerSyncAdapter(doc);
    const payload = { title: "Paintings", recommendedStructure: output, root: { title: "Paintings", children: [{ title: "Water Lilies" }, { title: "Haystacks" }] } };
    const model: LanguageModelV1 = {
      specificationVersion: "v1", provider: "fixture", modelId: "fixture", defaultObjectGenerationMode: "json",
      doGenerate: () => { throw new Error("Expected streaming"); },
      doStream: async ({ prompt: messages }) => {
        const system = messages.find(message => message.role === "system")?.content ?? "";
        expect(system).toContain(manual || clarified ? "REQUESTED STRUCTURE" : "INITIAL LAYOUT SUGGESTION");
        expect(system).toContain("treeTable");
        return { rawCall: { rawPrompt: messages, rawSettings: {} }, stream: new ReadableStream({ start(controller) {
          controller.enqueue({ type: "text-delta", textDelta: JSON.stringify(payload) });
          controller.enqueue({ type: "finish", finishReason: "stop", usage: { promptTokens: 10, completionTokens: 30 } });
          controller.close();
        } }) };
      },
    };
    await streamGenerateMindmap({
      adapter, sheetId: doc.activeSheetId, prompt, model,
      userIntentHints: manual ? { structure: manual } : undefined,
      ...(clarified ? { confirmedIntentSpec: spec("timeline"), clarificationAnswers: { structure: clarified } } : {}),
    });
    expect(adapter.getDocument().sheets[0].structure).toBe(expected);
    adapter.undo();
    expect(adapter.getDocument().sheets[0]).toEqual(doc.sheets[0]);
  });
});
