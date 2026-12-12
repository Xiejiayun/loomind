import type { DecisionTaskEvent } from "@mindmap/editor";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearOwnerDecisionPilotJournal, createDecisionPilotJournal, DECISION_PILOT_DB,
  DECISION_PILOT_MAX_EVENTS, DECISION_PILOT_MAX_OWNERS, summarizeDecisionPilot,
  validateDecisionTaskEvent, type DecisionPilotExport,
} from "../src/sources/pilot-journal.js";

const DAY = 86_400_000;
function event(type: DecisionTaskEvent["type"] = "task_started", fields: Partial<DecisionTaskEvent> = {}): DecisionTaskEvent {
  return { version: 1, eventId: crypto.randomUUID(), taskId: crypto.randomUUID(), type, occurredAt: new Date(Date.now()).toISOString(), ...fields };
}
function exported(events: DecisionTaskEvent[]): DecisionPilotExport {
  return { version: 1, anonymousParticipantId: crypto.randomUUID(), exportedAt: new Date(Date.now()).toISOString(), retentionDays: 30, usageCost: null, limitations: [], events };
}
async function database<T>(operation: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DECISION_PILOT_DB, 1);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const tx = db.transaction("journals", "readwrite");
    const request = operation(tx.objectStore("journals"));
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
async function pauseDigest() {
  let release!: () => void;
  let entered!: () => void;
  const paused = new Promise<void>((resolve) => { release = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "digest").mockImplementationOnce(async (algorithm, data) => {
    entered(); await paused; return digest(algorithm, data);
  });
  return { release, started };
}
beforeEach(() => { vi.stubGlobal("indexedDB", new IDBFactory()); vi.stubGlobal("IDBKeyRange", IDBKeyRange); });
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("local decision pilot consent and persistence", () => {
  it("is disabled without a participant or event until explicit consent", async () => {
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    expect(await journal.loadConfig()).toEqual({ enabled: false, anonymousParticipantId: null, eventCount: 0, retentionDays: 30, maxEvents: 1000 });
    expect(await journal.record(event())).toBe("disabled");
    await expect(journal.export()).rejects.toThrow("DECISION_PILOT_DISABLED");
    expect(await database((store) => store.getAll())).toEqual([]);
  });

  it("restores one anonymous participant per consenting owner and keeps owners separate", async () => {
    const owner = crypto.randomUUID();
    const journal = createDecisionPilotJournal(owner);
    const config = await journal.setEnabled(true);
    expect(config.anonymousParticipantId).not.toBe(owner);
    const action = event();
    await journal.record(action);
    expect(await createDecisionPilotJournal(owner).loadConfig()).toEqual({ ...config, eventCount: 1 });
    const other = createDecisionPilotJournal(crypto.randomUUID());
    expect(await other.loadConfig()).toMatchObject({ enabled: false, eventCount: 0 });
    expect((await other.setEnabled(true)).anonymousParticipantId).not.toBe(config.anonymousParticipantId);
    expect((await other.export()).events).toEqual([]);
    const data = await journal.export();
    expect(data.events).toEqual([action]);
    expect(data.usageCost).toBeNull();
    expect(data.events[0]).not.toHaveProperty("durationMs");
    const rows = await database((store) => store.getAll());
    expect(JSON.stringify(rows)).not.toContain(owner);
    expect(JSON.stringify(data)).not.toContain(rows[0].key);
  });

  it("deduplicates parallel handles atomically and captures the caller's initial snapshot", async () => {
    const owner = crypto.randomUUID();
    const first = createDecisionPilotJournal(owner);
    const second = createDecisionPilotJournal(owner);
    await first.setEnabled(true);
    const original = event("sources_preflighted", { sourceTypes: ["text"], sourceCount: 1 });
    const expected = structuredClone(original);
    const recording = first.record(original);
    original.sourceTypes!.push("web"); original.sourceCount = 99;
    expect(await Promise.all([recording, second.record({ ...expected, sourceCount: 7 }), first.record(expected)])).toEqual(["recorded", "duplicate", "duplicate"]);
    expect((await first.export()).events).toEqual([expected]);
  });

  it.each(["prompt", "fileName", "url", "token", "rawOwner", "message"])("rejects forbidden %s fields without storing their values", async (field) => {
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    await journal.setEnabled(true);
    await expect(journal.record({ ...event(), [field]: "private-canary" } as DecisionTaskEvent)).rejects.toThrow("DECISION_PILOT_EVENT_INVALID");
    expect((await journal.export()).events).toEqual([]);
    expect(JSON.stringify(await database((store) => store.getAll()))).not.toContain("private-canary");
  });

  it.each([
    { type: "unknown" }, { sourceMode: "unknown" }, { outcome: "unknown" }, { format: "unknown" }, { failure: "unknown" },
    { eventId: "raw-user-id" }, { taskId: "raw-map-id" }, { occurredAt: "yesterday" }, { sourceCount: -1 }, { passageCount: 1.5 },
    { durationMs: NaN }, { durationMs: -1 }, { durationMs: Infinity }, { proposalCount: 1_000_001 },
    { sourceTypes: ["unknown"] }, { sourceTypes: ["text", "text"] }, { sourceTypes: [{ toString: (): string => "text" }] },
  ])("rejects malformed or freeform values %#", (fields) => {
    expect(() => validateDecisionTaskEvent({ ...event(), ...fields })).toThrow("DECISION_PILOT_EVENT_INVALID");
  });

  it("rejects hidden and symbol fields as well as future/expired write timestamps", async () => {
    expect(() => validateDecisionTaskEvent({ ...event(), [Symbol("secret")]: "secret" })).toThrow("DECISION_PILOT_EVENT_INVALID");
    expect(() => validateDecisionTaskEvent(Object.defineProperty(event(), "prompt", { value: "secret" }))).toThrow("DECISION_PILOT_EVENT_INVALID");
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    await journal.setEnabled(true);
    await expect(journal.record(event("task_started", { occurredAt: new Date(Date.now() - 31 * DAY).toISOString() }))).rejects.toThrow("DECISION_PILOT_EVENT_INVALID");
    await expect(journal.record(event("task_started", { occurredAt: new Date(Date.now() + DAY).toISOString() }))).rejects.toThrow("DECISION_PILOT_EVENT_INVALID");
  });

  it("caps retained events and prunes events after thirty days", async () => {
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    await journal.setEnabled(true);
    const rows = await database((store) => store.getAll());
    const keep = Array.from({ length: DECISION_PILOT_MAX_EVENTS + 2 }, () => event());
    const expired = event("task_started", { occurredAt: new Date(Date.now() - 31 * DAY).toISOString() });
    await database((store) => store.put({ ...rows[0], events: [expired, ...keep] }));
    expect((await journal.export()).events).toEqual(keep.slice(-DECISION_PILOT_MAX_EVENTS));
    const next = event();
    await journal.record(next);
    expect((await journal.export()).events).toEqual([...keep.slice(-(DECISION_PILOT_MAX_EVENTS - 1)), next]);
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * DAY);
    expect(await journal.loadConfig()).toMatchObject({ enabled: false, anonymousParticipantId: null, eventCount: 0 });
    expect(await database((store) => store.getAll())).toEqual([]);
  });

  it("bounds owner partitions while retaining the currently active owner", async () => {
    let tick = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => tick++);
    const first = createDecisionPilotJournal(crypto.randomUUID());
    await first.setEnabled(true);
    for (let index = 0; index < DECISION_PILOT_MAX_OWNERS; index++) {
      await createDecisionPilotJournal(crypto.randomUUID()).setEnabled(true);
    }
    expect((await database((store) => store.getAll())).length).toBe(DECISION_PILOT_MAX_OWNERS);
    expect(await first.loadConfig()).toMatchObject({ enabled: false });
  });

  it("withdraws consent, deletes the participant, and requires a fresh identity for re-enabling", async () => {
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    const original = await journal.setEnabled(true);
    await journal.record(event());
    await journal.clear();
    expect(await journal.record(event())).toBe("disabled");
    expect(await journal.loadConfig()).toMatchObject({ enabled: false, anonymousParticipantId: null, eventCount: 0 });
    expect(await database((store) => store.getAll())).toEqual([]);
    const next = await journal.setEnabled(true);
    expect(next.anonymousParticipantId).not.toBe(original.anonymousParticipantId);
    expect((await journal.export()).events).toEqual([]);
  });

  it.each(["record", "export"] as const)("invalidates pending %s on logout without affecting another owner", async (operation) => {
    const owner = crypto.randomUUID();
    const journal = createDecisionPilotJournal(owner);
    const other = createDecisionPilotJournal(crypto.randomUUID());
    await journal.setEnabled(true); await journal.record(event()); await other.setEnabled(true);
    const pause = await pauseDigest();
    const pending = operation === "record" ? journal.record(event()) : journal.export();
    const rejected = expect(pending).rejects.toThrow("DECISION_PILOT_SESSION_EXPIRED");
    await pause.started;
    const clearing = clearOwnerDecisionPilotJournal(owner);
    pause.release();
    await Promise.all([clearing, rejected]);
    await expect(journal.record(event())).rejects.toThrow("DECISION_PILOT_SESSION_EXPIRED");
    await expect(journal.export()).rejects.toThrow("DECISION_PILOT_SESSION_EXPIRED");
    await expect(journal.setEnabled(true)).rejects.toThrow("DECISION_PILOT_SESSION_EXPIRED");
    expect(await createDecisionPilotJournal(owner).loadConfig()).toMatchObject({ enabled: false, eventCount: 0 });
    expect(await other.loadConfig()).toMatchObject({ enabled: true });
    expect((await database((store) => store.getAll())).length).toBe(1);
  });

  it("invalidates an in-flight export immediately when consent is withdrawn", async () => {
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    await journal.setEnabled(true);
    const pause = await pauseDigest();
    const pending = journal.export();
    const rejected = expect(pending).rejects.toThrow("DECISION_PILOT_SESSION_EXPIRED");
    await pause.started;
    const clearing = journal.clear();
    expect(await journal.record(event())).toBe("disabled");
    pause.release();
    await Promise.all([clearing, rejected]);
    expect(await database((store) => store.getAll())).toEqual([]);
  });

  it("keeps consent withdrawn after a failed deletion and discards residual data on explicit re-enable", async () => {
    const owner = crypto.randomUUID();
    const journal = createDecisionPilotJournal(owner);
    const original = await journal.setEnabled(true);
    await journal.record(event());
    const open = vi.spyOn(indexedDB, "open").mockImplementationOnce(() => { throw new Error("raw-secret-storage-error"); });
    await expect(journal.clear()).rejects.toThrow("DECISION_PILOT_STORAGE_UNAVAILABLE");
    open.mockRestore();
    expect(await journal.record(event())).toBe("disabled");
    expect(await createDecisionPilotJournal(owner).loadConfig()).toMatchObject({ enabled: false, anonymousParticipantId: null });
    await expect(journal.export()).rejects.toThrow("DECISION_PILOT_DISABLED");
    const next = await journal.setEnabled(true);
    expect(next.anonymousParticipantId).not.toBe(original.anonymousParticipantId);
    expect((await journal.export()).events).toEqual([]);
    await journal.clear();
    expect(await database((store) => store.getAll())).toEqual([]);
  });

  it("allows explicit deletion of corrupt storage instead of silently resuming it", async () => {
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    await journal.setEnabled(true);
    const rows = await database((store) => store.getAll());
    await database((store) => store.put({ ...rows[0], events: [{ ...event(), prompt: "secret" }] }));
    await expect(journal.export()).rejects.toThrow("DECISION_PILOT_STORAGE_INVALID");
    await journal.clear();
    expect(await database((store) => store.getAll())).toEqual([]);
  });

  it("reports unavailable storage and never falls back to network or localStorage", async () => {
    const fetch = vi.fn();
    const localStorage = { setItem: vi.fn(), getItem: vi.fn() };
    vi.stubGlobal("fetch", fetch); vi.stubGlobal("localStorage", localStorage); vi.stubGlobal("indexedDB", undefined);
    const journal = createDecisionPilotJournal(crypto.randomUUID());
    await expect(journal.loadConfig()).rejects.toThrow("DECISION_PILOT_STORAGE_UNAVAILABLE");
    await expect(journal.setEnabled(true)).rejects.toThrow("DECISION_PILOT_STORAGE_UNAVAILABLE");
    expect(fetch).not.toHaveBeenCalled(); expect(localStorage.setItem).not.toHaveBeenCalled(); expect(localStorage.getItem).not.toHaveBeenCalled();
  });

  it("reports a broken IndexedDB schema through the same bounded storage error", async () => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(DECISION_PILOT_DB, 1);
      request.onupgradeneeded = () => { request.result.createObjectStore("journals", { keyPath: "key" }); };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });
    await expect(createDecisionPilotJournal(crypto.randomUUID()).setEnabled(true)).rejects.toThrow("DECISION_PILOT_STORAGE_UNAVAILABLE");
  });
});

describe("decision pilot observed flow summary", () => {
  const beginning = Date.parse("2026-12-01T00:00:00.000Z");
  function flow(types: Array<DecisionTaskEvent["type"] | Partial<DecisionTaskEvent>>, start = beginning, taskId = crypto.randomUUID()) {
    return types.map((type, index) => event(typeof type === "string" ? type : type.type, {
      taskId, occurredAt: new Date(start + index * 1000).toISOString(), ...(typeof type === "string" ? {} : type),
    }));
  }
  const prefix = ["task_started", "sources_preflighted", "generation_completed"] as const;

  it.each(["evidence_reviewed", "proposal_accepted", "proposal_partially_accepted", "proposal_rejected"] as const)("counts a generation → %s → Memo/Pitch sequence once per task", (decision) => {
    const events = flow([...prefix, decision, { type: "deliverable_completed", format: "memo" }, { type: "deliverable_completed", format: "pitch" }]);
    const summary = summarizeDecisionPilot(exported([...events, ...events]), beginning + DAY);
    expect(summary).toMatchObject({ taskCount: 1, startedTaskCount: 1, flowCompletedTaskCount: 1, durationSampleCount: 0, usageCost: null,
      firstTaskActivation: { scope: "first_observed_task", status: "activated", taskId: events[0].taskId, activatedAt: events[4].occurredAt } });
    expect(summary.durationSamplesByType).toEqual({});
  });

  it.each([
    [...prefix, "evidence_opened", { type: "deliverable_completed", format: "memo" }],
    [...prefix, "evidence_reviewed", { type: "deliverable_completed", format: "backup" }],
    [...prefix, { type: "deliverable_completed", format: "memo" }, "evidence_reviewed"],
    [...prefix, "evidence_reviewed", "generation_completed", { type: "deliverable_completed", format: "memo" }],
    [...prefix, "evidence_reviewed", "generation_failed", { type: "deliverable_completed", format: "memo" }],
    ["task_started", "generation_completed", "evidence_reviewed", { type: "deliverable_completed", format: "memo" }],
    [...prefix, "proposal_stale", { type: "deliverable_completed", format: "memo" }],
  ] as Array<Array<DecisionTaskEvent["type"] | Partial<DecisionTaskEvent>>>)("does not inflate activation for incomplete operations %#", (...types) => {
    const summary = summarizeDecisionPilot(exported(flow(types)), beginning + DAY);
    expect(summary.flowCompletedTaskCount).toBe(0);
    expect(summary.firstTaskActivation.status).toBe("pending");
  });

  it("uses the first observed started task, not a later successful task or an event without a start", () => {
    const first = flow(["task_started"]);
    const later = flow([...prefix, "evidence_reviewed", { type: "deliverable_completed", format: "pitch" }], beginning + DAY);
    const result = summarizeDecisionPilot(exported([...later.reverse(), ...first]), beginning + 8 * DAY);
    expect(result).toMatchObject({ taskCount: 2, flowCompletedTaskCount: 1, firstTaskActivation: { taskId: first[0].taskId, status: "not_observed", activatedAt: null } });
    expect(summarizeDecisionPilot(exported(flow(["sources_preflighted"])), beginning + DAY).firstTaskActivation.status).toBe("not_started");
  });

  it("accepts completion at the seven-day boundary but not afterward", () => {
    const events = flow([...prefix, "evidence_reviewed", { type: "deliverable_completed", format: "memo", occurredAt: new Date(beginning + 7 * DAY).toISOString() }]);
    expect(summarizeDecisionPilot(exported(events), beginning + 8 * DAY).firstTaskActivation.status).toBe("activated");
    events[4].occurredAt = new Date(beginning + 7 * DAY + 1).toISOString();
    expect(summarizeDecisionPilot(exported(events), beginning + 8 * DAY).firstTaskActivation.status).toBe("not_observed");
  });

  it("keeps failure/cancellation counts separate and computes only supplied durations by event type", () => {
    const events = flow([
      "task_started", { type: "generation_failed", failure: "provider", outcome: "failed", durationMs: 200 },
      { type: "generation_failed", failure: "cancelled", outcome: "cancelled", durationMs: 100 },
      { type: "generation_completed", durationMs: 500 }, "evidence_opened",
    ]);
    const summary = summarizeDecisionPilot(exported([...events, events[1]]), beginning + DAY);
    expect(summary).toMatchObject({ failedEventCount: 1, cancelledEventCount: 1, durationSampleCount: 3,
      durationSamplesByType: { generation_failed: { count: 2, meanMs: 150 }, generation_completed: { count: 1, meanMs: 500 } } });
    expect(summary.durationSamplesByType).not.toHaveProperty("task_started");
  });
});
