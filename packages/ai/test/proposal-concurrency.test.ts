import { describe, expect, it } from "vitest";
import {
  createDocument, createRichText, createSheet, createTopic, findTopicLocation,
  getTopicEvidenceState, LocalImmerSyncAdapter, richTextToPlainText,
  type ApplyCommandOptions, type MindmapCommand, type SheetSourceTask, type TopicCitation,
} from "@loomind/core";
import { LoroSyncAdapter } from "@loomind/core/loro";
import {
  applyAiProposalItem, applyAiProposalsBatch, buildAiProposals,
  inspectAiProposal, refreshAiProposalStatuses,
} from "../src/proposals.js";

const citation: TopicCitation = { id: "source-1-p1", sourceName: "Interview", sourceKind: "text", locator: "P1", quote: "Save did not finish." };
const source = { citationId: citation.id, passageId: citation.id, sourceId: "source-1", versionId: "v1" };
const taskA: SheetSourceTask = { version: 1, taskId: "task-a", selectionHash: "a".repeat(64), mode: "sources_only" };
const taskB: SheetSourceTask = { version: 1, taskId: "task-b", selectionHash: "b".repeat(64), mode: "sources_only" };
function fixture() {
  return createDocument([createSheet("s", "Decision", createTopic("root", "Decision", {
    children: [createTopic("a", "Save", { note: { format: "markdown", text: "Original note" } }), createTopic("b", "Templates")],
  }))]);
}
function title(adapter: LocalImmerSyncAdapter | LoroSyncAdapter, id = "a", sheetId = "s") {
  return richTextToPlainText(findTopicLocation(adapter.getDocument().sheets.find((s) => s.id === sheetId)!, id)!.topic.title);
}

describe("proposal preconditions and dependency groups", () => {
  it("rejects a late title change but permits an unrelated branch edit", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "AI title" }]);
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "b", title: createRichText("Other edit") });
    expect(inspectAiProposal(adapter.getDocument(), item).status).toBe("pending");
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "a", title: createRichText("Manual title") });
    const report = applyAiProposalItem(adapter, item);
    expect(report.outcomes).toEqual([{ id: item.id, status: "stale", reason: "fields_changed" }]);
    expect(report.appliedCount).toBe(0);
    expect(title(adapter)).toBe("Manual title");
    expect(title(adapter, "b")).toBe("Other edit");
    adapter.undo();
    expect(inspectAiProposal(adapter.getDocument(), item).status).toBe("pending");
  });

  it("detects reparented and deleted targets without blocking on viewport or color changes", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setNote", targetTopicId: "a", markdown: "AI note" }]);
    adapter.applyCommand({ type: "topic/setManualOffset", sheetId: "s", topicId: "a", offset: { dx: 1, dy: 2 } });
    adapter.applyCommand({ type: "topic/setStyle", sheetId: "s", topicIds: ["a"], style: { fillColor: "#FF0000FF" } });
    expect(inspectAiProposal(adapter.getDocument(), item).status).toBe("pending");
    adapter.applyCommand({ type: "topic/reparent", sheetId: "s", topicId: "a", newParentId: "b" });
    expect(inspectAiProposal(adapter.getDocument(), item)).toEqual({ status: "stale", reason: "context_changed" });
    adapter.applyCommand({ type: "topic/delete", sheetId: "s", topicIds: ["b"] });
    expect(inspectAiProposal(adapter.getDocument(), item)).toEqual({ status: "conflict", reason: "target_missing" });
  });

  it("skips a changed dependency group while accepting an independent target", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const items = buildAiProposals(adapter.getDocument(), "s", [
      { kind: "setTitle", targetTopicId: "a", title: "AI title" },
      { kind: "setNote", targetTopicId: "a", markdown: "AI note" },
      { kind: "setTitle", targetTopicId: "b", title: "Independent title" },
    ]);
    adapter.applyCommand({ type: "topic/setNote", sheetId: "s", topicId: "a", text: "Concurrent note" });
    const report = applyAiProposalsBatch(adapter, items);
    expect(report.outcomes.map((item) => item.status)).toEqual(["stale", "stale", "accepted"]);
    expect(report.outcomes[0].reason).toBe("dependency_changed");
    expect(title(adapter)).toBe("Save");
    expect(title(adapter, "b")).toBe("Independent title");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].note?.text).toBe("Concurrent note");
  });

  it("preflights invalid dependent commands without partially applying the rename", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const before = adapter.getDocument();
    const items = buildAiProposals(before, "s", [
      { kind: "setTitle", targetTopicId: "root", title: "Must not apply" },
      { kind: "arrangeRootBranches", targetTopicId: "root", left: ["a"], right: ["missing"] },
    ]);
    const report = applyAiProposalsBatch(adapter, items);
    expect(report.outcomes.every((item) => item.status === "conflict" && item.reason === "preflight_failed")).toBe(true);
    expect(adapter.getDocument()).toBe(before);
    expect(adapter.canUndo()).toBe(false);
  });

  it("keeps multi-sheet batches on their own sheets and supports one undo", () => {
    const doc = fixture();
    doc.sheets.push(createSheet("s2", "Other", createTopic("root2", "Other", { children: [createTopic("c", "Third")] })));
    const adapter = new LocalImmerSyncAdapter(doc);
    const first = buildAiProposals(doc, "s", [{ kind: "setTitle", targetTopicId: "a", title: "A1" }], "en", "first");
    const second = buildAiProposals(doc, "s2", [{ kind: "setTitle", targetTopicId: "c", title: "C1" }], "en", "second");
    const report = applyAiProposalsBatch(adapter, [...first, ...second], "multi");
    expect(report.outcomes.every((outcome) => outcome.status === "accepted")).toBe(true);
    expect(title(adapter)).toBe("A1");
    expect(title(adapter, "c", "s2")).toBe("C1");
    adapter.undo();
    expect(adapter.getDocument()).toEqual(doc);
  });

  it("requires a fresh precondition for legacy proposals and does not replay accepted items", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "A1" }]);
    expect(applyAiProposalItem(adapter, { ...item, precondition: undefined }).outcomes[0].reason).toBe("missing_precondition");
    expect(applyAiProposalItem(adapter, { ...item, status: "accepted" }).outcomes).toEqual([]);
    expect(title(adapter)).toBe("Save");
  });
});

describe("proposal source-task ownership", () => {
  it("captures only a detached copy of the sheet's task identity", () => {
    const doc = fixture();
    const taskWithPrivateFields = { ...taskA, token: "private-token", passages: [citation] };
    doc.sheets[0].sourceTask = taskWithPrivateFields;
    const [item] = buildAiProposals(doc, "s", [{ kind: "setTitle", targetTopicId: "a", title: "A1" }]);
    expect(item.sourceTask).toEqual(taskA);
    expect(item.sourceTask).not.toBe(taskWithPrivateFields);
    taskWithPrivateFields.taskId = "other-task";
    expect(item.sourceTask?.taskId).toBe("task-a");
  });

  it("skips task A's pending proposal while accepting task B's independent proposal", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    const [old] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "A claim" }], "en", "task-a");
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskB });
    const [current] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "b", title: "B claim" }], "en", "task-b");
    const report = applyAiProposalsBatch(adapter, [old, current]);
    expect(report.outcomes[0]).toEqual({ id: old.id, status: "stale", reason: "context_changed" });
    expect(report.outcomes[1]).toMatchObject({ id: current.id, status: "accepted" });
    expect(title(adapter)).toBe("Save");
    expect(title(adapter, "b")).toBe("B claim");
  });

  it.each([
    { ...taskA, taskId: "different-task" },
    { ...taskA, selectionHash: "c".repeat(64) },
    { ...taskA, mode: "sources_plus_web" as const },
    null,
  ])("rejects a changed or removed source-task identity: %j", (sourceTask) => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "A claim" }]);
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask });
    expect(inspectAiProposal(adapter.getDocument(), item)).toEqual({ status: "stale", reason: "context_changed" });
    expect(applyAiProposalItem(adapter, item).appliedCount).toBe(0);
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    expect(refreshAiProposalStatuses(adapter.getDocument(), [{ ...item, status: "stale", reviewReason: "context_changed" }])[0].status).toBe("pending");
  });

  it("requires ownership on source-task sheets while retaining ordinary proposal compatibility", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const [ordinary] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "Ordinary edit" }]);
    expect(ordinary.sourceTask).toBeUndefined();
    expect(inspectAiProposal(adapter.getDocument(), ordinary).status).toBe("pending");
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    expect(applyAiProposalItem(adapter, ordinary).outcomes[0]).toMatchObject({ status: "stale", reason: "missing_precondition" });
    const [scoped] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "Source claim" }]);
    expect(inspectAiProposal(adapter.getDocument(), { ...scoped, sourceTask: undefined }))
      .toEqual({ status: "stale", reason: "missing_precondition" });
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: null });
    expect(applyAiProposalItem(adapter, ordinary).outcomes[0].status).toBe("accepted");
    expect(title(adapter)).toBe("Ordinary edit");
  });

  it.each([true, false])("never replays accepted additions after a task switch and restore (accepted snapshot: %s)", (withAcceptedState) => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "addChildren", targetTopicId: "a", items: [{ title: "Accepted once" }] }]);
    const outcome = applyAiProposalItem(adapter, item).outcomes[0];
    const accepted = { ...item, status: "accepted" as const, acceptedState: withAcceptedState ? outcome.appliedState : undefined };
    expect(refreshAiProposalStatuses(adapter.getDocument(), [accepted])[0].status).toBe("accepted");
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskB });
    const [blocked] = refreshAiProposalStatuses(adapter.getDocument(), [accepted]);
    expect(blocked).toMatchObject({ status: "conflict", reviewReason: "changed_after_apply" });
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    const [restored] = refreshAiProposalStatuses(adapter.getDocument(), [blocked]);
    expect(restored).toBe(blocked);
    expect(applyAiProposalItem(adapter, restored).outcomes[0]).toMatchObject({ status: "conflict", reason: "changed_after_apply" });
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toHaveLength(1);
  });

  it("detects a task switch from an apply observer and retains recovery history", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "A claim" }]);
    let active = true;
    adapter.subscribe(() => {
      if (!active) return;
      active = false;
      adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskB });
    });
    const report = applyAiProposalItem(adapter, item);
    expect(report.outcomes[0]).toMatchObject({ status: "conflict", reason: "changed_after_apply" });
    expect(report.recoveryRequired).toBe(true);
    expect(adapter.getDocument().sheets[0].sourceTask).toEqual(taskB);
  });

  it("honors a peer's imported task change without changing the existing canvas", () => {
    const adapter = new LoroSyncAdapter(fixture());
    adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskA });
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "Late claim" }]);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot());
    peer.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: taskB });
    adapter.importUpdates(peer.exportUpdates(adapter.getVersion()));
    expect(applyAiProposalItem(adapter, item).outcomes[0]).toMatchObject({ status: "stale", reason: "context_changed" });
    expect(title(adapter)).toBe("Save");
  });
});

describe("canonical evidence and partial additions", () => {
  it("binds canonical evidence after dependent title and note changes, while later text edits become stale", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const items = buildAiProposals(adapter.getDocument(), "s", [
      { kind: "setTitle", targetTopicId: "a", title: "Check saves" },
      { kind: "setNote", targetTopicId: "a", markdown: "Investigate before prioritizing." },
      { kind: "setProvenance", targetTopicId: "a", origin: "ai", citations: [citation] },
    ], "en", "canonical", [source]);
    expect(applyAiProposalsBatch(adapter, items).outcomes.every((item) => item.status === "accepted")).toBe(true);
    expect(getTopicEvidenceState(adapter.getDocument().sheets[0], "a").status).toBe("bound");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].provenance?.evidenceBinding?.sources).toEqual([source]);
    const later = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "A different claim" }], "en", "later", [source]);
    applyAiProposalsBatch(adapter, later);
    expect(getTopicEvidenceState(adapter.getDocument().sheets[0], "a").status).toBe("stale");
  });

  it("does not bind unrecognized evidence, and shows replaced citations as both a removal and addition", () => {
    const doc = fixture();
    doc.sheets[0].rootTopic.children[0].provenance = { origin: "ai", citations: [citation] };
    const changed = { ...citation, quote: "Different source text" };
    const [item] = buildAiProposals(doc, "s", [{ kind: "setProvenance", targetTopicId: "a", origin: "ai", citations: [changed] }]);
    expect(item.citationChanges).toEqual({ added: [changed], removed: [citation] });
    const adapter = new LocalImmerSyncAdapter(doc);
    applyAiProposalItem(adapter, item);
    expect(getTopicEvidenceState(adapter.getDocument().sheets[0], "a").status).toBe("unbound");
  });

  it("applies only selected children with their nested dependencies and canonical bindings", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "addChildren", targetTopicId: "a", items: [
      { title: "Skipped", citations: [citation] },
      { title: "Kept", citations: [citation], children: [{ title: "Nested", citations: [citation] }] },
    ] }], "en", "partial", [source]);
    if (item.op.kind !== "addChildren") throw new Error("fixture");
    const report = applyAiProposalItem(adapter, { ...item, op: { ...item.op, items: [item.op.items[1]] } });
    expect(report.addedNodes).toBe(2);
    const children = adapter.getDocument().sheets[0].rootTopic.children[0].children;
    expect(children.map((child) => richTextToPlainText(child.title))).toEqual(["Kept"]);
    for (const id of [children[0].id, children[0].children[0].id]) {
      expect(getTopicEvidenceState(adapter.getDocument().sheets[0], id).status).toBe("bound");
    }
    adapter.undo();
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toEqual([]);
  });
});

describe("adapter failure and collaboration recovery", () => {
  it("reports a reducer rejection and leaves the original document unchanged", () => {
    class RejectingAdapter extends LocalImmerSyncAdapter {
      override applyCommand(_command: MindmapCommand, _options?: ApplyCommandOptions) {
        return { code: "INVALID_COMMAND" as const, message: "Host rejected the batch" };
      }
    }
    const adapter = new RejectingAdapter(fixture());
    const before = adapter.getDocument();
    const items = buildAiProposals(before, "s", [{ kind: "setTitle", targetTopicId: "a", title: "A1" }]);
    const report = applyAiProposalsBatch(adapter, items);
    expect(report.outcomes[0]).toMatchObject({ status: "conflict", reason: "apply_failed" });
    expect(report.recoveryRequired).toBe(false);
    expect(adapter.getDocument()).toBe(before);
  });

  it("retains recovery snapshots on a partially writing host instead of resetting another edit", () => {
    class FailingAdapter extends LocalImmerSyncAdapter {
      override applyCommand(command: MindmapCommand, options?: ApplyCommandOptions) {
        if (command.type !== "batch") return super.applyCommand(command, options);
        super.applyCommand(command.commands[0], options);
        super.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "b", title: createRichText("Peer edit") });
        throw new Error("Host failure after a partial write");
      }
    }
    const adapter = new FailingAdapter(fixture());
    const before = adapter.getDocument();
    const items = buildAiProposals(before, "s", [
      { kind: "setTitle", targetTopicId: "a", title: "A1" },
      { kind: "setNote", targetTopicId: "a", markdown: "New note" },
    ]);
    const report = applyAiProposalsBatch(adapter, items);
    expect(report.recoveryRequired).toBe(true);
    expect(report.recoverySnapshots[0].before).toBe(before);
    expect(title(adapter, "b")).toBe("Peer edit");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].note?.text).toBe("Original note");
    expect(report.appliedCount).toBe(0);
    expect(report.outcomes.every((item) => item.status === "conflict")).toBe(true);
  });

  it("detects an observed change immediately after apply and a later change to an accepted item", () => {
    const adapter = new LocalImmerSyncAdapter(fixture());
    const [item] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "A1" }]);
    let active = true;
    adapter.subscribe(() => {
      if (!active) return;
      active = false;
      adapter.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "a", title: createRichText("Observed peer title") });
    });
    const report = applyAiProposalItem(adapter, item);
    expect(report.outcomes[0]).toMatchObject({ status: "conflict", reason: "changed_after_apply" });
    expect(title(adapter)).toBe("Observed peer title");
    const [fresh] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "A2" }]);
    const accepted = applyAiProposalItem(adapter, fresh).outcomes[0];
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "a", title: createRichText("Later edit") });
    expect(refreshAiProposalStatuses(adapter.getDocument(), [{ ...fresh, status: "accepted", acceptedState: accepted.appliedState }])[0])
      .toMatchObject({ status: "conflict", reviewReason: "changed_after_apply" });
  });

  it("preserves semantic Loro updates, peer sync and undo, rejecting a proposal after an imported peer edit", () => {
    const adapter = new LoroSyncAdapter(fixture());
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot());
    const items = buildAiProposals(adapter.getDocument(), "s", [
      { kind: "setTitle", targetTopicId: "a", title: "A1" },
      { kind: "addChildren", targetTopicId: "a", items: [{ title: "Check", citations: [citation] }] },
    ], "en", "loro", [source]);
    expect(applyAiProposalsBatch(adapter, items).outcomes.every((item) => item.status === "accepted")).toBe(true);
    peer.importUpdates(adapter.exportUpdates(peer.getVersion()));
    expect(peer.getDocument()).toEqual(adapter.getDocument());
    adapter.undo();
    expect(title(adapter)).toBe("Save");
    expect(adapter.getDocument().sheets[0].rootTopic.children[0].children).toEqual([]);
    peer.importUpdates(adapter.exportUpdates(peer.getVersion()));
    const [late] = buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "a", title: "Late AI" }]);
    peer.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "a", title: createRichText("Peer title") });
    adapter.importUpdates(peer.exportUpdates(adapter.getVersion()));
    expect(applyAiProposalItem(adapter, late).outcomes[0].status).toBe("stale");
    expect(title(adapter)).toBe("Peer title");
  });
});
