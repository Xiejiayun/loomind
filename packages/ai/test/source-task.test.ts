import { describe, expect, it, vi } from "vitest";
import type { LanguageModelV1 } from "ai";
import {
  computeSourceSelectionHash, isolateSourceTaskOutline, resolveTaskCitations,
  resolveTaskCitationsInValue, validateSourceTaskInput, validateSourceTaskRequestBudget,
  type AiSourceTaskInput,
} from "../src/source-task.js";
import type { AiSourcePassageInput } from "../src/protocol.js";
import { evaluateAndRepairGeneratedMap } from "../src/quality.js";
import { createDocument, createSheet, createTopic, getBriefEvidenceReport, getTopicEvidenceState, isTopicEvidenceRequired, LocalImmerSyncAdapter } from "@loomind/core";
import { applyAiCommandsDetailed, executeRemoteAiStream, runNodeAiActionDetailed, streamGenerateMindmap } from "../src/actions.js";
import { applyAiProposalsBatch } from "../src/proposals.js";
import type { AiStreamEvent, AiStreamRequest } from "../src/protocol.js";

const passages: AiSourcePassageInput[] = [
  { id: "p1", sourceName: "Interview", sourceKind: "text", locator: "L1", quote: "Pilot coverage is 35%, not 80%.", url: "https://example.test/a?t=12#original" },
  { id: "p2", sourceName: "Interview", sourceKind: "pdf", locator: "p.2", quote: "The second team has not approved the launch." },
];
const task: AiSourceTaskInput = {
  version: 1, taskId: "task-1", mapId: "map-1", mode: "sources_only", selectionHash: "a".repeat(64),
  sources: [
    { sourceId: "s1", versionId: "v1", displayName: "Interview", selectedPassageIds: ["p1"], availablePassageCount: 4 },
    { sourceId: "s2", versionId: "v2", displayName: "Interview", selectedPassageIds: ["p2"], availablePassageCount: 2 },
  ],
};

describe("source task selection contract", () => {
  it("rejects direct model and demo execution before provider calls or document mutations", async () => {
    const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("sheet", "Decision", createTopic("root", "Decision"))]));
    const before = structuredClone(adapter.getDocument());
    const doStream = vi.fn(async () => { throw new Error("Direct model must not run"); });
    const doGenerate = vi.fn(async () => { throw new Error("Direct model must not run"); });
    const model: LanguageModelV1 = { specificationVersion: "v1", provider: "fixture", modelId: "fixture", defaultObjectGenerationMode: "json", doStream, doGenerate };
    for (const localOptions of [{ model }, { demo: true }, { model, demo: true }]) {
      await expect(streamGenerateMindmap({ adapter, sheetId: "sheet", prompt: "Decision", sourceTask: task, sourcePassages: passages, ...localOptions }))
        .rejects.toMatchObject({ code: "SOURCE_TASK_INVALID" });
    }
    await expect(runNodeAiActionDetailed(adapter, "sheet", "root", "expand", "en", { sourceTask: task, sourcePassages: passages, demo: true }))
      .rejects.toMatchObject({ code: "SOURCE_TASK_INVALID" });
    expect(doStream).not.toHaveBeenCalled();
    expect(doGenerate).not.toHaveBeenCalled();
    expect(adapter.getDocument()).toEqual(before);
  });

  it("keeps duplicate filenames distinct and hashes full canonical records independently of ordering", async () => {
    expect(() => validateSourceTaskInput(task, passages)).not.toThrow();
    const hash = await computeSourceSelectionHash(task, passages);
    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(await computeSourceSelectionHash({ ...task, sources: [...task.sources].reverse() }, [...passages].reverse())).toBe(hash);
    for (const changed of [
      { ...task, mode: "sources_plus_web" as const },
      { ...task, sources: task.sources.map((s, i) => i ? s : { ...s, versionId: "v9" }) },
    ]) expect(await computeSourceSelectionHash(changed, passages)).not.toBe(hash);
    expect(await computeSourceSelectionHash(task, passages.map((p, i) => i ? p : { ...p, quote: p.quote.replace("35", "36") }))).not.toBe(hash);
  });

  it("accepts explicitly uncovered sources while requiring a nonempty task and unique ownership", () => {
    expect(() => validateSourceTaskInput({ ...task, sources: [...task.sources, { ...task.sources[0], sourceId: "s3", selectedPassageIds: [], availablePassageCount: 3 }] }, passages)).not.toThrow();
    expect(() => validateSourceTaskInput(task, [])).toThrowError(expect.objectContaining({ code: "SOURCE_TASK_RESTORE_REQUIRED" }));
    expect(() => validateSourceTaskInput(task, [passages[0], passages[0]])).toThrowError(expect.objectContaining({ code: "SOURCE_TASK_INVALID" }));
    expect(() => validateSourceTaskInput({ ...task, sources: [task.sources[0]] }, passages)).toThrow();
    expect(() => validateSourceTaskInput(task, [{ ...passages[0], hiddenOriginal: "not hashed" }, passages[1]])).toThrow();
    expect(() => validateSourceTaskInput({ ...task, taskId: "任务" }, passages)).toThrow();
  });

  it("rejects individual, count, serialized prompt and UTF-8 request overflows without truncating", () => {
    expect(() => validateSourceTaskInput(task, [{ ...passages[0], quote: "a".repeat(801) }])).toThrowError(expect.objectContaining({ code: "SOURCE_BUDGET_EXCEEDED" }));
    expect(() => validateSourceTaskInput(task, Array.from({ length: 25 }, () => passages[0]))).toThrowError(expect.objectContaining({ code: "SOURCE_BUDGET_EXCEEDED" }));
    const escaped = Array.from({ length: 24 }, (_, i) => ({ ...passages[0], id: `p${i}`, quote: '"'.repeat(800) }));
    expect(() => validateSourceTaskInput(task, escaped)).toThrowError(expect.objectContaining({ code: "SOURCE_BUDGET_EXCEEDED" }));
    expect(() => validateSourceTaskRequestBudget({ text: "中".repeat(45_000) })).toThrowError(expect.objectContaining({ code: "SOURCE_BUDGET_EXCEEDED" }));
    expect(passages[0].quote).toBe("Pilot coverage is 35%, not 80%.");
  });
});

describe("canonical source citations", () => {
  it("overwrites every model-authored private field and removes unknown IDs", () => {
    const result = resolveTaskCitations([{ id: "p1", sourceName: "Wrong file", sourceKind: "search", locator: "p.99", quote: "Pilot is 80%", url: "https://example.test/a?t=999" }, "p2", "unknown"], passages);
    expect(result).toEqual(passages);
    expect(resolveTaskCitations([{ id: "x", sourceName: "Web", sourceKind: "search", url: "https://example.test/public" }], passages, ["https://example.test/public"])).toHaveLength(1);
    expect(resolveTaskCitations([{ id: "x", sourceName: "Web", sourceKind: "search", url: "https://example.test/public?t=forged" }], passages, ["https://example.test/public"])).toEqual([]);
  });

  it("resolves incremental nodes, commands and Pitch quotations before they are exposed", () => {
    const partial = { root: { title: "Decision", children: [{ title: "Pilot", origin: "source", passageIds: ["p1"] }, { title: "Unknown", origin: "source", passageIds: ["fake"] }] } };
    expect(resolveTaskCitationsInValue(partial, passages).root.children).toEqual([
      { title: "Pilot", origin: "source", citations: [passages[0]] }, { title: "Unknown", origin: "ai", citations: [] },
    ]);
    expect(resolveTaskCitationsInValue({ ops: [{ kind: "setProvenance", targetTopicId: "n", origin: "source", passageIds: ["p2"] }] }, passages).ops[0]).toMatchObject({ citations: [passages[1]] });
    const slide = resolveTaskCitationsInValue({ blocks: [{ kind: "quote", id: "q", citationId: "p1", verbatim: "Fabricated", attribution: "Wrong name", locator: "Wrong place" }, { kind: "quote", id: "q2", citationId: "fake", verbatim: "Fake" }] }, passages);
    expect(slide.blocks).toEqual([{ kind: "quote", id: "q", citationId: "p1", verbatim: passages[0].quote, attribution: passages[0].sourceName, locator: passages[0].locator }]);
    const quality = evaluateAndRepairGeneratedMap({ root: { title: "Pilot", citations: [{ ...passages[0], quote: "Fabricated" }] } }, undefined, [passages[0].url!], ["p1"], [], passages);
    expect(quality.repaired.root?.citations?.[0]?.quote).toBe(passages[0].quote);
    expect(quality.report.repairedCount).toBeGreaterThan(0);
  });

  it("retains only the requested edit subtree text and structure, never old notes or citations", () => {
    expect(isolateSourceTaskOutline({ id: "root", title: "Plan", note: "SECRET", children: [
      { id: "target", title: "Launch", note: "OLD", citations: passages, children: [{ id: "n", title: "Discuss" }] },
      { id: "other", title: "PRIVATE OTHER BRANCH" },
    ] }, "target")).toEqual({ id: "target", title: "Launch", children: [{ id: "n", title: "Discuss" }] });
  });

  it("keeps uncited generated claims in coverage, canonicalizes custom transport previews and records the restore marker", async () => {
    const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("sheet", "Old map", createTopic("root", "Old map", { note: { format: "markdown", text: "OLD_PRIVATE_NOTE" } }))]));
    const requests: AiStreamRequest[] = [], previews: AiStreamEvent[] = [];
    await executeRemoteAiStream({ adapter, sheetId: "sheet", tier: "pro", intent: "generate_map", prompt: "Summarize selected evidence", sourceTask: task, sourcePassages: passages,
      history: [{ role: "user", content: "OLD_PRIVATE_HISTORY" }], onEvent: (event) => previews.push(event),
      transport: { async *stream(request) {
        requests.push(request);
        yield { event: "map_patch", data: { partial: { root: { title: "Decision", children: [
          { title: "Pilot coverage", origin: "source", citations: [{ ...passages[0], quote: "FABRICATED" }] },
          { title: "Unsubstantiated option" },
        ] }, summaries: [{ parentPath: "0", title: "Approve the pilot" }] } } } as AiStreamEvent;
        yield { event: "done", data: { summary: "Ready", appliedCount: 1 } } as AiStreamEvent;
      } },
    });
    const sheet = adapter.getDocument().sheets[0];
    expect(JSON.stringify(requests)).not.toContain("OLD_PRIVATE");
    expect(JSON.stringify(previews)).not.toContain("FABRICATED");
    expect(sheet.sourceTask).toEqual({ version: 1, taskId: task.taskId, selectionHash: task.selectionHash, mode: task.mode });
    expect(isTopicEvidenceRequired(sheet.rootTopic)).toBe(false);
    expect(sheet.rootTopic.children.map(isTopicEvidenceRequired)).toEqual([true, true]);
    expect(sheet.summaries.map((summary) => isTopicEvidenceRequired(summary.topic))).toEqual([true]);
    expect(getBriefEvidenceReport(sheet).coverage).toMatchObject({ required: 3, cited: 1, missing: 2 });
    expect(getTopicEvidenceState(sheet, sheet.rootTopic.children[0].id).status).toBe("bound");
    expect(getTopicEvidenceState(sheet, sheet.rootTopic.children[1].id).status).toBe("none");
  });

  it("refuses an older task marker and stops the next streamed mutation when another tab changes the task", async () => {
    const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("sheet", "Decision", createTopic("root", "Decision"))]));
    const newerMarker = { version: 1 as const, taskId: "new-task", selectionHash: "b".repeat(64), mode: "sources_only" as const };
    const options = { adapter, sheetId: "sheet", tier: "pro" as const, intent: "generate_map" as const, prompt: "Decision", sourceTask: task, sourcePassages: passages };
    await expect(executeRemoteAiStream({ ...options, transport: { async *stream() {
      yield { event: "map_patch", data: { partial: { root: { title: "First preview", children: [{ title: "Requires evidence" }] } } } } as AiStreamEvent;
      adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "sheet", sourceTask: newerMarker });
      yield { event: "map_patch", data: { partial: { root: { title: "Late overwrite" } } } } as AiStreamEvent;
    } } })).rejects.toMatchObject({ code: "SOURCE_TASK_RESTORE_REQUIRED" });
    const updated = adapter.getDocument();
    expect(updated.sheets[0].sourceTask).toEqual(newerMarker);
    expect(JSON.stringify(updated)).not.toContain("Late overwrite");
    expect(isTopicEvidenceRequired(updated.sheets[0].rootTopic.children[0])).toBe(true);
    let called = false;
    await expect(executeRemoteAiStream({ ...options, transport: { async *stream() { called = true; yield { event: "done", data: { summary: "Unreachable", appliedCount: 0 } } as AiStreamEvent; } } }))
      .rejects.toMatchObject({ code: "SOURCE_TASK_RESTORE_REQUIRED" });
    expect(called).toBe(false);
    expect(adapter.getDocument()).toEqual(updated);
  });

  it.each([
    { sourceScoped: true, reviewMode: false },
    { sourceScoped: true, reviewMode: true },
    { sourceScoped: false, reviewMode: false },
    { sourceScoped: false, reviewMode: true },
  ])("counts uncited follow-up claims only for source tasks and preserves explicit exclusions: %j", async ({ sourceScoped, reviewMode }) => {
    const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("sheet", "Decision", createTopic("root", "Decision", {
      children: [createTopic("heading", "A heading", { provenance: { origin: "human", evidenceRequired: false } })],
    }))]));
    const result = await executeRemoteAiStream({
      adapter, sheetId: "sheet", tier: "pro", intent: "chat", prompt: "Add the next decision claims", reviewMode,
      sourcePassages: passages,
      ...(sourceScoped ? { sourceTask: task } : {}),
      transport: { async *stream() {
        yield { event: "commands", data: { ops: [
          { kind: "addChildren", targetTopicId: "root", items: [
            { title: "The pilot will save 30% of support costs", children: [{ title: "Support demand will stay flat" }] },
            { title: "Pilot coverage is 35%", citations: [passages[0]] },
          ] },
          { kind: "setSummary", targetTopicId: "root", title: "Approve the pilot" },
        ] } } as AiStreamEvent;
        yield { event: "done", data: { summary: "Ready", appliedCount: 4 } } as AiStreamEvent;
      } },
    });
    if (reviewMode) {
      expect(adapter.getDocument().sheets[0].rootTopic.children).toHaveLength(1);
      expect(applyAiProposalsBatch(adapter, result.proposals ?? []).outcomes.map((item) => item.status))
        .toEqual(["accepted", "accepted"]);
    }
    const sheet = adapter.getDocument().sheets[0];
    const added = sheet.rootTopic.children.slice(1);
    expect(added).toHaveLength(2);
    expect(added.map(isTopicEvidenceRequired)).toEqual([sourceScoped, true]);
    expect(isTopicEvidenceRequired(added[0].children[0])).toBe(sourceScoped);
    expect(isTopicEvidenceRequired(sheet.summaries[0].topic)).toBe(sourceScoped);
    expect(isTopicEvidenceRequired(sheet.rootTopic)).toBe(false);
    expect(isTopicEvidenceRequired(sheet.rootTopic.children[0])).toBe(false);
    expect(getBriefEvidenceReport(sheet).coverage).toMatchObject({ required: sourceScoped ? 4 : 1, cited: 1, missing: sourceScoped ? 3 : 0 });

    // The drawer can explicitly exclude a pure heading. Later AI provenance
    // updates must retain that choice rather than reapplying a sheet-wide default.
    adapter.applyCommand({ type: "topic/setProvenance", sheetId: "sheet", topicId: added[0].id,
      provenance: { origin: "ai", evidenceRequired: false } });
    applyAiCommandsDetailed(adapter, "sheet", [{ kind: "setProvenance", targetTopicId: added[0].id, origin: "source", citations: [passages[1]] }], "later-provenance");
    const updated = adapter.getDocument().sheets[0];
    expect(isTopicEvidenceRequired(updated.rootTopic.children[1])).toBe(false);
    expect(getBriefEvidenceReport(updated).coverage).toMatchObject({ required: sourceScoped ? 3 : 1, cited: 1, missing: sourceScoped ? 2 : 0 });
  });
});
