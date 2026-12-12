import { expect, it, vi } from "vitest";
import { createDocument, createSheet, createTopic } from "@loomind/core";
import { buildAiProposals } from "@loomind/ai";
import { emitCompletedDecisionGeneration, emitDecisionProposalAcceptance, emitDecisionProposalEvents, emitDecisionTaskEvent } from "../src/decision-task-events.js";
import type { DecisionTaskEvent } from "../src/ai-runtime.js";

it("does not count a successful text-only reply as producing a decision artifact", () => {
  const sink = vi.fn();
  expect(emitCompletedDecisionGeneration(sink, crypto.randomUUID(), { appliedCount: 0 }, 100)).toBe(false);
  expect(sink).not.toHaveBeenCalled();
});

it("counts a materialized edit or actual review proposals once at the completion boundary", () => {
  const doc = createDocument([createSheet("s", "Decision", createTopic("root", "Decision"))]);
  const proposals = buildAiProposals(doc, "s", [{ kind: "setTitle", targetTopicId: "root", title: "Revised" }]);
  const sink = vi.fn();
  const taskId = crypto.randomUUID();
  expect(emitCompletedDecisionGeneration(sink, taskId, { appliedCount: 0, proposals }, 120)).toBe(true);
  expect(emitCompletedDecisionGeneration(sink, taskId, { appliedCount: 1 }, 80)).toBe(true);
  expect(sink).toHaveBeenCalledTimes(2);
  expect(sink.mock.calls[0][0]).toMatchObject({ taskId, type: "generation_completed", proposalCount: 1, durationMs: 120 });
  expect(JSON.stringify(sink.mock.calls)).not.toContain("Revised");
});

it("keeps optional host instrumentation failures out of successful edit control flow", () => {
  expect(emitDecisionTaskEvent(() => { throw new Error("host storage failure"); }, { taskId: crypto.randomUUID(), type: "evidence_reviewed" })).toBe(false);
});

function mixedTasks() {
  const originalTask = { version: 1 as const, taskId: crypto.randomUUID(), selectionHash: "a".repeat(64), mode: "sources_only" as const };
  const otherSheetTask = { ...originalTask, taskId: crypto.randomUUID() };
  const replacementTask = { ...originalTask, taskId: crypto.randomUUID(), selectionHash: "b".repeat(64) };
  const doc = createDocument([
    createSheet("first", "Private first sheet", createTopic("first-root", "Private first decision"), { sourceTask: originalTask }),
    createSheet("second", "Private second sheet", createTopic("second-root", "Private second decision"), { sourceTask: otherSheetTask }),
    createSheet("plain", "Unscoped", createTopic("plain-root", "Unscoped")),
  ]);
  const original = buildAiProposals(doc, "first", [
    { kind: "setTitle", targetTopicId: "first-root", title: "Private revised claim" },
    { kind: "setNote", targetTopicId: "first-root", markdown: "Private supporting context" },
  ], "en", "old-task");
  const other = buildAiProposals(doc, "second", [{ kind: "setTitle", targetTopicId: "second-root", title: "Another private claim" }], "en", "other-sheet");
  doc.sheets[0].sourceTask = replacementTask;
  const replacement = buildAiProposals(doc, "first", [{ kind: "setTitle", targetTopicId: "first-root", title: "Replacement claim" }], "en", "new-task");
  const unscoped = buildAiProposals(doc, "plain", [{ kind: "setTitle", targetTopicId: "plain-root", title: "No task" }], "en", "plain");
  return { originalTask, otherSheetTask, replacementTask, original, other, replacement, unscoped };
}

it.each(["proposal_rejected", "proposal_stale"] as const)("keeps %s events attached to their task across sheets and source replacements", (type) => {
  const { originalTask, otherSheetTask, replacementTask, original, other, replacement, unscoped } = mixedTasks();
  const events: DecisionTaskEvent[] = [];
  emitDecisionProposalEvents((event) => events.push(event), type, [...original, ...other, ...replacement, ...unscoped, original[0]]);
  expect(events.map(({ taskId, proposalCount }) => ({ taskId, proposalCount }))).toEqual([
    { taskId: originalTask.taskId, proposalCount: 2 }, { taskId: otherSheetTask.taskId, proposalCount: 1 },
    { taskId: replacementTask.taskId, proposalCount: 1 },
  ]);
  expect(events.every((event) => event.type === type)).toBe(true);
  expect(JSON.stringify(events)).not.toMatch(/Private|Replacement claim|first-root|second-root|selectionHash/);
});

it("records only accepted IDs and computes partial acceptance for each originating task", () => {
  const { originalTask, otherSheetTask, original, other, replacement, unscoped } = mixedTasks();
  const events: DecisionTaskEvent[] = [];
  emitDecisionProposalAcceptance((event) => events.push(event), [...original, ...other, ...replacement, ...unscoped], [
    { id: original[0].id, status: "accepted" }, { id: original[1].id, status: "stale" },
    { id: other[0].id, status: "accepted" }, { id: replacement[0].id, status: "conflict" },
    { id: unscoped[0].id, status: "accepted" }, { id: "unknown-proposal", status: "accepted" },
  ]);
  expect(events.map(({ taskId, type, proposalCount }) => ({ taskId, type, proposalCount }))).toEqual([
    { taskId: originalTask.taskId, type: "proposal_partially_accepted", proposalCount: 1 },
    { taskId: otherSheetTask.taskId, type: "proposal_accepted", proposalCount: 1 },
  ]);
});

it("preserves explicit child selection as partial acceptance and never invents a task for legacy proposals", () => {
  const { originalTask, original, unscoped } = mixedTasks();
  const events: DecisionTaskEvent[] = [];
  const sink = (event: DecisionTaskEvent) => events.push(event);
  emitDecisionProposalAcceptance(sink, [original[0]], [{ id: original[0].id, status: "accepted" }], true);
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ taskId: originalTask.taskId, type: "proposal_partially_accepted", proposalCount: 1 });
  emitDecisionProposalAcceptance(sink, original, original.map(({ id }) => ({ id, status: "stale" })));
  emitDecisionProposalAcceptance(sink, unscoped, unscoped.map(({ id }) => ({ id, status: "accepted" })));
  emitDecisionProposalEvents(sink, "proposal_rejected", unscoped);
  expect(events).toHaveLength(1);
});
