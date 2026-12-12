import { expect, it } from "vitest";
import { buildSourceTaskSession, createNamedSource } from "../src/sources/preflight.js";
import { sourcePreflightEvent } from "../src/sources/task-events.js";
import { validateDecisionTaskEvent } from "../src/sources/pilot-journal.js";

it("records selection counts without source contents or private identity", async () => {
  const draft = { ...createNamedSource(), name: "Private customer name", text: "Selected secret\n\nOmitted secret", selected: [0] };
  const session = await buildSourceTaskSession([draft], "Private decision question", "private-map", "sources_only");
  const event = sourcePreflightEvent(session);
  expect(validateDecisionTaskEvent(event)).toEqual(event);
  expect(event).toMatchObject({ taskId: session.task.taskId, type: "sources_preflighted", sourceCount: 1, passageCount: 1, sourceTypes: ["text"] });
  for (const secret of [draft.name, draft.sourceId, draft.versionId, session.prompt, "Selected secret", "Omitted secret", "private-map"]) {
    expect(JSON.stringify(event)).not.toContain(secret);
  }
});
