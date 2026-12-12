import type { AiSourceTaskSession, DecisionTaskEvent } from "@mindmap/editor";

/** Count only the validated selection; never copy names, quotes, source/map IDs or receipts. */
export function sourcePreflightEvent(session: AiSourceTaskSession): DecisionTaskEvent {
  return {
    version: 1,
    eventId: crypto.randomUUID(),
    taskId: session.task.taskId,
    type: "sources_preflighted",
    occurredAt: new Date().toISOString(),
    sourceCount: session.task.sources.length,
    passageCount: session.sourcePassages.length,
    sourceTypes: [...new Set(session.sourcePassages.map((passage) => passage.sourceKind))],
    sourceMode: session.task.mode,
  };
}
