import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDocument, createSheet, createTopic, createRichText } from "@mindmap/core";
import type { AiProposalRecoveryRecord } from "@mindmap/editor";
import { clearOwnerProposalRecovery, createProposalRecoveryPersistence, MAX_PROPOSAL_RECOVERY_BYTES, MAX_PROPOSAL_RECOVERY_RECORDS, PROPOSAL_RECOVERY_DB } from "../src/sources/proposal-recovery.js";

function record(id: string = crypto.randomUUID()): AiProposalRecoveryRecord {
  const before = createDocument([createSheet("s", "Decision", createTopic("root", "Before"))]);
  const proposed = structuredClone(before);
  proposed.sheets[0].rootTopic.title = createRichText("Proposed");
  return { version: 1, id, createdAt: new Date().toISOString(), snapshots: [{ proposalIds: ["p1"], before, proposed }] };
}
async function corruptRecord(owner: string, mapId: string, id: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(PROPOSAL_RECOVERY_DB, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction("recoveries", "readwrite");
    tx.objectStore("recoveries").put({ key: JSON.stringify([owner, mapId, id]), scope: JSON.stringify([owner, mapId]), owner, mapId, record: { id } });
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
beforeEach(() => { vi.stubGlobal("indexedDB", new IDBFactory()); vi.stubGlobal("IDBKeyRange", IDBKeyRange); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("persistent proposal recovery", () => {
  it("restores exact copies after a new handle and isolates owners, maps, and ambiguous separator keys", async () => {
    const first = record();
    await createProposalRecoveryPersistence("alice", "map").save(first);
    expect(await createProposalRecoveryPersistence("alice", "map").load()).toEqual([first]);
    expect(await createProposalRecoveryPersistence("bob", "map").load()).toEqual([]);
    expect(await createProposalRecoveryPersistence("alice", "other").load()).toEqual([]);
    await createProposalRecoveryPersistence("alice:team", "map").save(record("left"));
    await createProposalRecoveryPersistence("alice", "team:map").save(record("right"));
    expect((await createProposalRecoveryPersistence("alice:team", "map").load())[0].id).toBe("left");
    expect((await createProposalRecoveryPersistence("alice", "team:map").load())[0].id).toBe("right");
  });

  it("captures caller-owned content before asynchronous work and refuses to replace an existing ID", async () => {
    const persistence = createProposalRecoveryPersistence("owner", "map");
    const original = record();
    const expected = structuredClone(original);
    const pending = persistence.save(original);
    original.snapshots[0].proposed.sheets[0].rootTopic.title = createRichText("Caller mutation");
    await pending;
    expect(await persistence.load()).toEqual([expected]);
    await expect(persistence.save(original)).rejects.toThrow("PROPOSAL_RECOVERY_EXISTS");
    expect(await persistence.load()).toEqual([expected]);
  });

  it("fails closed at capacity, never evicts, and allows explicit scoped deletion before retry", async () => {
    const a = createProposalRecoveryPersistence("owner", "map");
    const b = createProposalRecoveryPersistence("owner", "map");
    for (let index = 0; index < MAX_PROPOSAL_RECOVERY_RECORDS - 1; index += 1) await a.save(record(`record-${index}`));
    const settled = await Promise.allSettled([a.save(record("one-more")), b.save(record("over-limit"))]);
    expect(settled.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect((settled[1] as PromiseRejectedResult).reason.message).toBe("PROPOSAL_RECOVERY_CAPACITY");
    const full = await a.load();
    expect(full).toHaveLength(MAX_PROPOSAL_RECOVERY_RECORDS);
    expect(full.some((item) => item.id === "record-0")).toBe(true);
    await createProposalRecoveryPersistence("other", "map").remove("record-0");
    expect(await a.load()).toHaveLength(MAX_PROPOSAL_RECOVERY_RECORDS);
    await b.remove("record-0");
    await a.save(record("retry"));
    const next = await b.load();
    expect(next).toHaveLength(MAX_PROPOSAL_RECOVERY_RECORDS);
    expect(next.some((item) => item.id === "record-0")).toBe(false);
    expect(next.some((item) => item.id === "retry")).toBe(true);
  });

  it("enforces the actual byte budget as well as record count", async () => {
    const persistence = createProposalRecoveryPersistence("owner", "map");
    const large = record();
    large.snapshots[0].proposed.sheets[0].rootTopic.note = { format: "markdown", text: "字".repeat(Math.floor(MAX_PROPOSAL_RECOVERY_BYTES / 5)) };
    await persistence.save(large);
    const next = structuredClone(large);
    next.id = "another-large";
    await expect(persistence.save(next)).rejects.toThrow("PROPOSAL_RECOVERY_CAPACITY");
    expect(await persistence.load()).toEqual([large]);
    next.snapshots[0].proposed.sheets[0].rootTopic.note!.text += "字".repeat(Math.floor(MAX_PROPOSAL_RECOVERY_BYTES / 5));
    await expect(persistence.save(next)).rejects.toThrow("PROPOSAL_RECOVERY_CAPACITY");
  });

  it("clears only the signing-out owner and invalidates queued writes and previous handles", async () => {
    const owner = crypto.randomUUID();
    const previous = createProposalRecoveryPersistence(owner, "map");
    const otherMap = createProposalRecoveryPersistence(owner, "other-map");
    const otherOwner = createProposalRecoveryPersistence("other", "map");
    await previous.save(record());
    await otherMap.save(record());
    const retained = record();
    await otherOwner.save(retained);
    const pending = previous.save(record());
    const rejected = expect(pending).rejects.toThrow("PROPOSAL_RECOVERY_CANCELLED");
    await clearOwnerProposalRecovery(owner);
    await rejected;
    expect(await createProposalRecoveryPersistence(owner, "map").load()).toEqual([]);
    expect(await createProposalRecoveryPersistence(owner, "other-map").load()).toEqual([]);
    expect(await otherOwner.load()).toEqual([retained]);
    await expect(previous.save(record())).rejects.toThrow("PROPOSAL_RECOVERY_CANCELLED");
    await expect(previous.load()).rejects.toThrow("PROPOSAL_RECOVERY_CANCELLED");
  });

  it("rejects malformed or corrupted snapshots without silently deleting existing copies", async () => {
    const persistence = createProposalRecoveryPersistence("owner", "map");
    const good = record("good");
    await persistence.save(good);
    const invalid = record();
    invalid.snapshots[0].proposed.sheets = [];
    await expect(persistence.save(invalid)).rejects.toThrow("PROPOSAL_RECOVERY_INVALID");
    expect(await persistence.load()).toEqual([good]);
    await corruptRecord("owner", "map", "bad");
    await expect(persistence.load()).rejects.toThrow("PROPOSAL_RECOVERY_INVALID");
    await expect(persistence.save(record())).rejects.toThrow("PROPOSAL_RECOVERY_INVALID");
    await persistence.remove("bad");
    expect(await persistence.load()).toEqual([good]);
  });

  it("reports unavailable storage and never falls back to memory or another owner's copies", async () => {
    const persistence = createProposalRecoveryPersistence("owner", "map");
    vi.stubGlobal("indexedDB", undefined);
    await expect(persistence.load()).rejects.toThrow("PROPOSAL_RECOVERY_UNAVAILABLE");
    await expect(persistence.save(record())).rejects.toThrow("PROPOSAL_RECOVERY_UNAVAILABLE");
    await expect(persistence.remove("old")).rejects.toThrow("PROPOSAL_RECOVERY_UNAVAILABLE");
    await expect(clearOwnerProposalRecovery("owner")).rejects.toThrow("PROPOSAL_RECOVERY_UNAVAILABLE");
  });
});
