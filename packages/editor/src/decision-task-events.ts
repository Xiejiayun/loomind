import type { DecisionTaskEvent } from "./ai-runtime.js";
import type { AiExecutionResult, AiProposalItem, ApplyAiProposalsReport } from "@loomind/ai";

export type DecisionTaskEventSink = (event: DecisionTaskEvent) => void;
export type DecisionTaskEventInput = Omit<DecisionTaskEvent, "version" | "eventId" | "occurredAt">;

type ProposalIdentity = Pick<AiProposalItem, "id" | "sourceTask">;
function proposalsByTask(items: readonly ProposalIdentity[]): Map<string, ProposalIdentity[]> {
  const grouped = new Map<string, ProposalIdentity[]>();
  const seen = new Set<string>();
  for (const item of items) {
    if (!item.sourceTask || seen.has(item.id)) continue;
    seen.add(item.id);
    const group = grouped.get(item.sourceTask.taskId) ?? [];
    group.push(item);
    grouped.set(item.sourceTask.taskId, group);
  }
  return grouped;
}

/** Proposals retain their originating task even after changing sheets or selecting new sources. */
export function emitDecisionProposalEvents(sink: DecisionTaskEventSink | undefined,
  type: "proposal_rejected" | "proposal_stale", items: readonly ProposalIdentity[]): void {
  for (const [taskId, group] of proposalsByTask(items)) {
    emitDecisionTaskEvent(sink, { type, taskId, proposalCount: group.length });
  }
}

/** Only applied outcomes count, with partial acceptance evaluated separately for each task. */
export function emitDecisionProposalAcceptance(sink: DecisionTaskEventSink | undefined,
  items: readonly ProposalIdentity[], outcomes: ApplyAiProposalsReport["outcomes"], partial = false): void {
  const accepted = new Set(outcomes.filter((outcome) => outcome.status === "accepted").map((outcome) => outcome.id));
  for (const [taskId, group] of proposalsByTask(items)) {
    const proposalCount = group.filter((item) => accepted.has(item.id)).length;
    if (proposalCount === 0) continue;
    emitDecisionTaskEvent(sink, { type: partial || proposalCount < group.length ? "proposal_partially_accepted" : "proposal_accepted",
      taskId, proposalCount });
  }
}

/** A successful conversation alone is not a generated or revised decision artifact. */
export function emitCompletedDecisionGeneration(sink: DecisionTaskEventSink | undefined, taskId: string,
  result: Pick<AiExecutionResult, "appliedCount" | "proposals" | "clarification" | "outlineDraft">, durationMs: number): boolean {
  if (result.clarification || result.outlineDraft || (result.appliedCount === 0 && !result.proposals?.length)) return false;
  return emitDecisionTaskEvent(sink, { type: "generation_completed", taskId, outcome: "completed", durationMs,
    proposalCount: result.proposals?.length ?? 0 });
}

/** A host opting into instrumentation must never turn a completed edit into a UI failure. */
export function emitDecisionTaskEvent(sink: DecisionTaskEventSink | undefined, input: DecisionTaskEventInput): boolean {
  if (!sink) return false;
  try {
    sink({ ...input, version: 1, eventId: crypto.randomUUID(), occurredAt: new Date().toISOString() });
    return true;
  } catch {
    // Host sinks own delivery/error reporting. Instrumentation is optional to the SDK.
    return false;
  }
}
