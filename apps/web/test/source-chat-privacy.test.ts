import { describe, expect, it } from "vitest";
import type { AiChatMessage } from "@mindmap/editor";
import { projectAiChatForCloud } from "../src/drafts/ai-chat.js";

describe("source-task chat cloud projection", () => {
  it("keeps local evidence and continuation credentials out of shared cloud chat", () => {
    const task = { version: 1, taskId: "private-task", mapId: "map", mode: "sources_only", selectionHash: "a".repeat(64),
      sources: [], continuationToken: "secret-continuation-token" };
    // Deliberately minimal old/partially streamed cards: projection must not require
    // a valid generated outline to remove local credentials.
    const messages = [{
      id: "assistant", role: "assistant", content: "Please clarify the decision.",
      sourceTaskId: "private-task", requestSourcePassages: [{ id: "p1", sourceName: "Private file", sourceKind: "text", quote: "Selected private original" }],
      clarification: { sourceTask: task, questions: [] }, outlineDraft: { sourceTask: task, outline: { title: "Decision outline" } },
    }] as unknown as AiChatMessage[];
    const projected = projectAiChatForCloud(messages);
    const serialized = JSON.stringify(projected);
    expect(serialized).not.toContain("secret-continuation-token");
    expect(serialized).not.toContain("Selected private original");
    expect(serialized).not.toContain("Private file");
    expect(serialized).not.toContain("requestSourcePassages");
    expect(serialized).toContain("Decision outline");
    expect(projected[0].sourceTaskId).toBe("private-task");
    expect(messages[0].requestSourcePassages?.[0].quote).toBe("Selected private original");
    expect(JSON.stringify(messages)).toContain("secret-continuation-token");
  });
});
