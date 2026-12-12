import { describe, expect, it, vi } from "vitest";
import { createDocument, createSheet, createTopic, createRichText, LocalImmerSyncAdapter, richTextToPlainText, type ApplyCommandOptions, type MindmapCommand } from "@loomind/core";
import { buildAiProposals } from "@loomind/ai";
import { acceptAiProposalsWithRecovery, type AiProposalRecoveryPersistence, type AiProposalRecoveryRecord } from "../src/proposal-recovery.js";

function fixture() {
  const adapter = new LocalImmerSyncAdapter(createDocument([createSheet("s", "Decision", createTopic("root", "Decision", {
    children: [createTopic("a", "Existing"), createTopic("b", "Independent")],
  }))]));
  const items = buildAiProposals(adapter.getDocument(), "s", [{ kind: "addChildren", targetTopicId: "a", items: [{ title: "Proposed child" }] }]);
  return { adapter, items };
}
function persistence(save: AiProposalRecoveryPersistence["save"]): AiProposalRecoveryPersistence {
  return { save, load: async () => [], remove: async () => {} };
}

describe("durable proposal acceptance", () => {
  it("saves before applying, including exact generated IDs, and retains successful recovery copies", async () => {
    const { adapter, items } = fixture();
    const before = adapter.getDocument();
    let saved!: AiProposalRecoveryRecord;
    const result = await acceptAiProposalsWithRecovery(adapter, items, persistence(async (record) => {
      expect(adapter.getDocument()).toBe(before);
      saved = structuredClone(record);
    }));
    expect(result.report.outcomes[0].status).toBe("accepted");
    expect(saved.snapshots[0].before).toEqual(before);
    expect(saved.snapshots[0].proposed).toEqual(adapter.getDocument());
    expect(result.record).toEqual(saved);
    adapter.undo();
    expect(adapter.getDocument()).toEqual(before);
  });

  it("does not accept any group if durable storage fails", async () => {
    const { adapter, items } = fixture();
    const before = adapter.getDocument();
    items.push(...buildAiProposals(before, "s", [{ kind: "setTitle", targetTopicId: "b", title: "AI edit" }], "en", "second"));
    await expect(acceptAiProposalsWithRecovery(adapter, items, persistence(async () => { throw new Error("PROPOSAL_RECOVERY_CAPACITY"); })))
      .rejects.toThrow("PROPOSAL_RECOVERY_CAPACITY");
    expect(adapter.getDocument()).toBe(before);
    expect(adapter.canUndo()).toBe(false);
  });

  it("rechecks changed fields after a delayed save and still accepts an independent group", async () => {
    const { adapter, items } = fixture();
    items.push(...buildAiProposals(adapter.getDocument(), "s", [{ kind: "setTitle", targetTopicId: "b", title: "AI edit" }], "en", "second"));
    const result = await acceptAiProposalsWithRecovery(adapter, items, persistence(async () => {
      await Promise.resolve();
      adapter.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "a", title: createRichText("Human edit during save") });
    }));
    expect(result.report.outcomes.map((item) => item.status)).toEqual(["stale", "accepted"]);
    const [a, b] = adapter.getDocument().sheets[0].rootTopic.children;
    expect(richTextToPlainText(a.title)).toBe("Human edit during save");
    expect(a.children).toHaveLength(0);
    expect(richTextToPlainText(b.title)).toBe("AI edit");
  });

  it("does not apply after the host leaves the map while save is pending", async () => {
    const { adapter, items } = fixture();
    const before = adapter.getDocument();
    let active = true;
    await expect(acceptAiProposalsWithRecovery(adapter, items, persistence(async () => { active = false; }), { isActive: () => active }))
      .rejects.toThrow("PROPOSAL_RECOVERY_CANCELLED");
    expect(adapter.getDocument()).toBe(before);
  });

  it("isolates persisted snapshots and prepared commands from host/caller mutation", async () => {
    const { adapter, items } = fixture();
    const result = await acceptAiProposalsWithRecovery(adapter, items, persistence(async (record) => {
      record.snapshots[0].proposed.sheets[0].rootTopic.children[0].children[0].id = "tampered";
      items[0].op = { kind: "setTitle", targetTopicId: "b", title: "Mutated proposal" };
    }));
    expect(result.report.outcomes[0].status).toBe("accepted");
    const [a, b] = adapter.getDocument().sheets[0].rootTopic.children;
    expect(a.children[0].id).not.toBe("tampered");
    expect(richTextToPlainText(b.title)).toBe("Independent");
    expect(result.record?.snapshots[0].proposed).toEqual(adapter.getDocument());
  });

  it("retains both snapshots when an adapter mutates then throws, without replacing the live map", async () => {
    const { adapter, items } = fixture();
    class FailingAdapter extends LocalImmerSyncAdapter {
      override applyCommand(command: MindmapCommand, options?: ApplyCommandOptions): never {
        super.applyCommand(command, options);
        super.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "b", title: createRichText("Concurrent edit") });
        throw new Error("Adapter failure");
      }
    }
    const broken = new FailingAdapter(adapter.getDocument());
    const save = vi.fn(async (_record: AiProposalRecoveryRecord) => {});
    const result = await acceptAiProposalsWithRecovery(broken, items, persistence(save));
    expect(save).toHaveBeenCalledOnce();
    expect(result.report.recoveryRequired).toBe(true);
    expect(result.report.outcomes[0].reason).toBe("apply_failed");
    expect(richTextToPlainText(broken.getDocument().sheets[0].rootTopic.children[1].title)).toBe("Concurrent edit");
    expect(result.record?.snapshots[0].before.sheets[0].rootTopic.children[0].children).toHaveLength(0);
    expect(result.record?.snapshots[0].proposed.sheets[0].rootTopic.children[0].children).toHaveLength(1);
  });

  it("does not persist already stale or rejected work and preserves optional SDK operation", async () => {
    const { adapter, items } = fixture();
    const save = vi.fn(async (_record: AiProposalRecoveryRecord) => {});
    const skipped = await acceptAiProposalsWithRecovery(adapter, [{ ...items[0], precondition: undefined }], persistence(save));
    expect(skipped.report.outcomes[0].status).toBe("stale");
    expect(save).not.toHaveBeenCalled();
    const result = await acceptAiProposalsWithRecovery(adapter, items);
    expect(result.report.outcomes[0].status).toBe("accepted");
    expect(result.record).toBeUndefined();
  });
});
