import type { DecisionTaskEvent } from "@mindmap/editor";

export const DECISION_PILOT_DB = "loomind-decision-pilot-v1";
export const DECISION_PILOT_RETENTION_DAYS = 30 as const;
export const DECISION_PILOT_MAX_EVENTS = 1000 as const;
export const DECISION_PILOT_MAX_OWNERS = 16;
const STORE = "journals";
const DAY_MS = 86_400_000;
const RETENTION_MS = DECISION_PILOT_RETENTION_DAYS * DAY_MS;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TYPES: readonly DecisionTaskEvent["type"][] = [
  "sources_preflighted", "task_started", "outline_confirmed", "generation_completed", "generation_failed",
  "evidence_opened", "evidence_reviewed", "proposal_accepted", "proposal_partially_accepted", "proposal_rejected", "proposal_stale", "deliverable_completed",
];
const EVENT_FIELDS = new Set(["version", "eventId", "taskId", "type", "occurredAt", "sourceCount", "passageCount", "sourceTypes", "sourceMode", "durationMs", "outcome", "failure", "format", "proposalCount"]);
const LIMITATIONS = [
  "Local opt-in operation events, not sampled production analytics. Export is a local download; nothing is uploaded.",
  "Events do not prove substantive reviewer use, decision quality, time saved, retention, or product-market fit.",
  "The first observed task may not be the participant's first real task. Logs expire after 30 days and retain at most 1000 events per local participant.",
  "Provider cost is unknown (null). This is not a billing ledger; reconcile real supplier invoices separately.",
];

export interface DecisionPilotConfig {
  enabled: boolean;
  anonymousParticipantId: string | null;
  eventCount: number;
  retentionDays: typeof DECISION_PILOT_RETENTION_DAYS;
  maxEvents: typeof DECISION_PILOT_MAX_EVENTS;
}
export interface DecisionPilotExport {
  version: 1;
  anonymousParticipantId: string;
  exportedAt: string;
  retentionDays: typeof DECISION_PILOT_RETENTION_DAYS;
  usageCost: null;
  limitations: string[];
  events: DecisionTaskEvent[];
}
export interface DecisionPilotJournal {
  loadConfig(): Promise<DecisionPilotConfig>;
  setEnabled(enabled: boolean): Promise<DecisionPilotConfig>;
  record(event: DecisionTaskEvent): Promise<"recorded" | "duplicate" | "disabled">;
  export(): Promise<DecisionPilotExport>;
  /** Opt out and erase local events and participant identity. The handle can be explicitly enabled again. */
  clear(): Promise<void>;
}
type PilotErrorCode = "DECISION_PILOT_EVENT_INVALID" | "DECISION_PILOT_STORAGE_UNAVAILABLE" | "DECISION_PILOT_STORAGE_INVALID" | "DECISION_PILOT_SESSION_EXPIRED" | "DECISION_PILOT_DISABLED";
export class DecisionPilotError extends Error {
  constructor(readonly code: PilotErrorCode) { super(code); this.name = "DecisionPilotError"; }
}
function fail(code: PilotErrorCode): never { throw new DecisionPilotError(code); }
const plain = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === "object" && !Array.isArray(value));
const isoTime = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

/** An explicit allowlist prevents accidental prompt/name/URL/error/token collection at runtime. */
export function validateDecisionTaskEvent(value: unknown): DecisionTaskEvent {
  if (!plain(value) || Reflect.ownKeys(value).some((key) => typeof key !== "string" || !EVENT_FIELDS.has(key)) || value.version !== 1 ||
      typeof value.eventId !== "string" || !UUID.test(value.eventId) || typeof value.taskId !== "string" || !UUID.test(value.taskId) ||
      !TYPES.includes(value.type as DecisionTaskEvent["type"]) || !isoTime(value.occurredAt)) fail("DECISION_PILOT_EVENT_INVALID");
  const result: DecisionTaskEvent = { version: 1, eventId: value.eventId, taskId: value.taskId,
    type: value.type as DecisionTaskEvent["type"], occurredAt: value.occurredAt };
  for (const key of ["sourceCount", "passageCount", "proposalCount"] as const) {
    const number = value[key];
    if (number === undefined) continue;
    if (typeof number !== "number" || !Number.isSafeInteger(number) || number < 0 || number > 1_000_000) fail("DECISION_PILOT_EVENT_INVALID");
    result[key] = number;
  }
  if (value.durationMs !== undefined) {
    if (typeof value.durationMs !== "number" || !Number.isFinite(value.durationMs) || value.durationMs < 0 || value.durationMs > RETENTION_MS) fail("DECISION_PILOT_EVENT_INVALID");
    result.durationMs = value.durationMs;
  }
  const enumerated = {
    sourceMode: ["sources_only", "sources_plus_web"], outcome: ["completed", "cancelled", "failed"],
    failure: ["cancelled", "source_unavailable", "budget", "provider", "other"], format: ["memo", "pitch", "backup"],
  } as const;
  for (const key of Object.keys(enumerated) as Array<keyof typeof enumerated>) {
    const entry = value[key];
    if (entry === undefined) continue;
    if (typeof entry !== "string" || !(enumerated[key] as readonly string[]).includes(entry)) fail("DECISION_PILOT_EVENT_INVALID");
    Object.assign(result, { [key]: entry });
  }
  if (value.sourceTypes !== undefined) {
    if (!Array.isArray(value.sourceTypes) || value.sourceTypes.length > 3 || new Set(value.sourceTypes).size !== value.sourceTypes.length ||
        value.sourceTypes.some((kind) => typeof kind !== "string" || !["text", "pdf", "web"].includes(kind))) fail("DECISION_PILOT_EVENT_INVALID");
    result.sourceTypes = [...value.sourceTypes] as DecisionTaskEvent["sourceTypes"];
  }
  return result;
}

interface StoredJournal {
  key: string;
  version: 1;
  anonymousParticipantId: string;
  updatedAt: number;
  events: DecisionTaskEvent[];
}
const ownerEpochs = new Map<string, number>();
const writeEpochs = new Map<string, number>();
// Revoke consent synchronously even if IndexedDB deletion subsequently fails.
const ownerConsentBlocked = new Set<string>();
const ownerQueues = new Map<string, Promise<unknown>>();
const epoch = (owner: string) => ownerEpochs.get(owner) ?? 0;
const writeEpoch = (owner: string) => writeEpochs.get(owner) ?? 0;
function enqueue<T>(owner: string, operation: () => Promise<T>): Promise<T> {
  const promise = (ownerQueues.get(owner) ?? Promise.resolve()).catch(() => undefined).then(operation);
  ownerQueues.set(owner, promise);
  const done = () => { if (ownerQueues.get(owner) === promise) ownerQueues.delete(owner); };
  void promise.then(done, done);
  return promise;
}
async function ownerKey(owner: string): Promise<string> {
  if (!owner) fail("DECISION_PILOT_SESSION_EXPIRED");
  // The account identifier is only used for local partition derivation, never stored or exported.
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`loomind:decision-pilot:v1:${owner}`));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open(DECISION_PILOT_DB, 1); }
    catch { reject(new DecisionPilotError("DECISION_PILOT_STORAGE_UNAVAILABLE")); return; }
    let settled = false;
    const failure = () => { settled = true; reject(new DecisionPilotError("DECISION_PILOT_STORAGE_UNAVAILABLE")); };
    request.onerror = failure;
    request.onblocked = failure;
    request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: "key" }).createIndex("updatedAt", "updatedAt"); };
    request.onsuccess = () => {
      if (settled) { request.result.close(); return; }
      settled = true;
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
  });
}
function decodeJournal(raw: unknown, key: string, now: number): StoredJournal | null {
  if (raw === undefined) return null;
  if (!plain(raw) || Object.keys(raw).some((field) => !["key", "version", "anonymousParticipantId", "updatedAt", "events"].includes(field)) ||
      raw.key !== key || raw.version !== 1 || typeof raw.anonymousParticipantId !== "string" || !UUID.test(raw.anonymousParticipantId) ||
      typeof raw.updatedAt !== "number" || !Number.isFinite(raw.updatedAt) || !Array.isArray(raw.events)) fail("DECISION_PILOT_STORAGE_INVALID");
  if (raw.updatedAt <= now - RETENTION_MS) return null;
  let events: DecisionTaskEvent[];
  try { events = raw.events.map(validateDecisionTaskEvent); }
  catch { fail("DECISION_PILOT_STORAGE_INVALID"); }
  const seen = new Set<string>();
  events = events.filter((event) => {
    if (Date.parse(event.occurredAt) <= now - RETENTION_MS || seen.has(event.eventId)) return false;
    seen.add(event.eventId); return true;
  }).slice(-DECISION_PILOT_MAX_EVENTS);
  return { key, version: 1, anonymousParticipantId: raw.anonymousParticipantId, updatedAt: raw.updatedAt, events };
}
function config(record: StoredJournal | null): DecisionPilotConfig {
  return { enabled: Boolean(record), anonymousParticipantId: record?.anonymousParticipantId ?? null,
    eventCount: record?.events.length ?? 0, retentionDays: DECISION_PILOT_RETENTION_DAYS, maxEvents: DECISION_PILOT_MAX_EVENTS };
}

async function mutate<T>(key: string, assertActive: () => void,
  update: (previous: StoredJournal | null, now: number) => { record: StoredJournal | null; result: T }, erase = false): Promise<T> {
  const db = await openDb();
  try { assertActive(); } catch (error) { db.close(); throw error; }
  return new Promise((resolve, reject) => {
    let tx: IDBTransaction;
    let store: IDBObjectStore;
    try { tx = db.transaction(STORE, "readwrite"); store = tx.objectStore(STORE); }
    catch { db.close(); reject(new DecisionPilotError("DECISION_PILOT_STORAGE_UNAVAILABLE")); return; }
    let result: T;
    let reason: unknown;
    const now = Date.now();
    const abort = (error: unknown) => { reason = error; try { tx.abort(); } catch { /* Already completed. */ } };
    tx.onerror = tx.onabort = () => { db.close(); reject(reason instanceof DecisionPilotError ? reason : new DecisionPilotError("DECISION_PILOT_STORAGE_UNAVAILABLE")); };
    tx.oncomplete = () => {
      db.close();
      try { assertActive(); resolve(result); } catch (error) { reject(error); }
    };
    let request: IDBRequest<unknown>;
    try {
      const expired = store.index("updatedAt").openCursor(IDBKeyRange.upperBound(now - RETENTION_MS));
      expired.onsuccess = () => {
        try { if (expired.result) { expired.result.delete(); expired.result.continue(); } }
        catch (error) { abort(error); }
      };
      request = store.get(key);
    } catch (error) { abort(error); return; }
    request.onsuccess = () => {
      try {
        assertActive();
        const next = update(erase ? null : decodeJournal(request.result, key, now), now);
        result = next.result;
        if (next.record) store.put(next.record); else store.delete(key);
        // A shared browser also has a finite owner-partition budget. Keep the active partition.
        const all = store.getAll();
        all.onsuccess = () => {
          try {
            const records = all.result as StoredJournal[];
            records.filter((row) => row.key !== key).sort((a, b) => a.updatedAt - b.updatedAt)
              .slice(0, Math.max(0, records.length - DECISION_PILOT_MAX_OWNERS)).forEach((row) => store.delete(row.key));
          } catch (error) { abort(error); }
        };
      } catch (error) { abort(error); }
    };
  });
}

export function createDecisionPilotJournal(owner: string): DecisionPilotJournal {
  if (!owner) fail("DECISION_PILOT_SESSION_EXPIRED");
  const handleEpoch = epoch(owner);
  const assertActive = () => { if (handleEpoch !== epoch(owner)) fail("DECISION_PILOT_SESSION_EXPIRED"); };
  const run = <T>(operation: (key: string) => Promise<T>) => {
    assertActive();
    return enqueue(owner, async () => { assertActive(); const key = await ownerKey(owner); assertActive(); return operation(key); });
  };
  const setEnabled = async (enabled: boolean): Promise<DecisionPilotConfig> => {
    assertActive();
    if (!enabled) { ownerConsentBlocked.add(owner); writeEpochs.set(owner, writeEpoch(owner) + 1); }
    const reset = ownerConsentBlocked.has(owner);
    const revision = writeEpoch(owner);
    const current = () => { assertActive(); if (revision !== writeEpoch(owner)) fail("DECISION_PILOT_SESSION_EXPIRED"); };
    const result = await run((key) => mutate(key, current, (previous, now) => {
      const record = enabled ? previous ?? { key, version: 1 as const, anonymousParticipantId: crypto.randomUUID(), updatedAt: now, events: [] } : null;
      return { record, result: config(record) };
    }, !enabled || reset));
    current();
    if (enabled) ownerConsentBlocked.delete(owner);
    return result;
  };
  return {
    async loadConfig() {
      assertActive();
      if (ownerConsentBlocked.has(owner)) return config(null);
      const current = () => { assertActive(); if (ownerConsentBlocked.has(owner)) fail("DECISION_PILOT_DISABLED"); };
      return run((key) => mutate(key, current, (record) => ({ record, result: config(record) })));
    },
    setEnabled,
    async record(input) {
      assertActive();
      if (ownerConsentBlocked.has(owner)) return "disabled";
      const snapshot = validateDecisionTaskEvent(input);
      const revision = writeEpoch(owner);
      const current = () => { assertActive(); if (revision !== writeEpoch(owner)) fail("DECISION_PILOT_SESSION_EXPIRED"); };
      return run((key) => mutate<"recorded" | "duplicate" | "disabled">(key, current, (record, now) => {
        if (!record) return { record, result: "disabled" };
        const occurredAt = Date.parse(snapshot.occurredAt);
        if (occurredAt <= now - RETENTION_MS || occurredAt > now + 5 * 60_000) fail("DECISION_PILOT_EVENT_INVALID");
        if (record.events.some((event) => event.eventId === snapshot.eventId)) return { record, result: "duplicate" };
        const next = { ...record, updatedAt: now, events: [...record.events, snapshot].slice(-DECISION_PILOT_MAX_EVENTS) };
        return { record: next, result: "recorded" };
      }));
    },
    async export() {
      assertActive();
      if (ownerConsentBlocked.has(owner)) fail("DECISION_PILOT_DISABLED");
      const revision = writeEpoch(owner);
      const current = () => { assertActive(); if (revision !== writeEpoch(owner)) fail("DECISION_PILOT_SESSION_EXPIRED"); };
      return run((key) => mutate(key, current, (record, now) => {
        if (!record) fail("DECISION_PILOT_DISABLED");
        return { record, result: { version: 1 as const, anonymousParticipantId: record.anonymousParticipantId,
          exportedAt: new Date(now).toISOString(), retentionDays: DECISION_PILOT_RETENTION_DAYS, usageCost: null,
          limitations: [...LIMITATIONS], events: record.events.map(validateDecisionTaskEvent) } satisfies DecisionPilotExport };
      }));
    },
    async clear() { await setEnabled(false); },
  };
}

/** Call at logout before awaiting network work. Old handles/queued exports cannot restore or read the cleared session. */
export async function clearOwnerDecisionPilotJournal(owner: string): Promise<void> {
  ownerConsentBlocked.add(owner);
  ownerEpochs.set(owner, epoch(owner) + 1);
  writeEpochs.set(owner, writeEpoch(owner) + 1);
  await enqueue(owner, async () => { const key = await ownerKey(owner); await mutate(key, () => {}, () => ({ record: null, result: undefined }), true); });
}

export interface DecisionPilotSummary {
  taskCount: number;
  startedTaskCount: number;
  flowCompletedTaskCount: number;
  failedEventCount: number;
  cancelledEventCount: number;
  durationSampleCount: number;
  durationSamplesByType: Partial<Record<DecisionTaskEvent["type"], { count: number; meanMs: number }>>;
  firstTaskActivation: { scope: "first_observed_task"; taskId: string | null; startedAt: string | null; deadline: string | null; activatedAt: string | null; status: "not_started" | "activated" | "pending" | "not_observed" };
  usageCost: null;
}

/** Observed operation sequences only. Opening a citation or creating a backup is insufficient. */
export function summarizeDecisionPilot(data: DecisionPilotExport, now = Date.now()): DecisionPilotSummary {
  if (!Number.isFinite(now)) fail("DECISION_PILOT_EVENT_INVALID");
  const seen = new Set<string>();
  const events = data.events.map(validateDecisionTaskEvent).filter((event) => {
    if (seen.has(event.eventId) || Date.parse(event.occurredAt) > now) return false;
    seen.add(event.eventId); return true;
  }).sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  const tasks = new Map<string, { startedAt?: string; preflight: boolean; generated: boolean; decision: boolean; completedAt?: string }>();
  const samples = new Map<DecisionTaskEvent["type"], number[]>();
  let failedEventCount = 0, cancelledEventCount = 0;
  for (const event of events) {
    const task = tasks.get(event.taskId) ?? { preflight: false, generated: false, decision: false };
    tasks.set(event.taskId, task);
    const cancelled = event.outcome === "cancelled" || event.failure === "cancelled";
    const failed = !cancelled && (event.outcome === "failed" || event.type === "generation_failed");
    if (cancelled) cancelledEventCount++;
    if (failed) failedEventCount++;
    if (event.durationMs !== undefined) samples.set(event.type, [...(samples.get(event.type) ?? []), event.durationMs]);
    if (event.type === "task_started") task.startedAt ??= event.occurredAt;
    if (event.type === "sources_preflighted") { task.preflight = !failed && !cancelled; task.generated = false; task.decision = false; }
    if (event.type === "generation_completed" || event.type === "generation_failed") { task.generated = task.preflight && !failed && !cancelled; task.decision = false; }
    if (task.generated && !failed && !cancelled && ["evidence_reviewed", "proposal_accepted", "proposal_partially_accepted", "proposal_rejected"].includes(event.type)) task.decision = true;
    if (task.generated && task.decision && !failed && !cancelled && event.type === "deliverable_completed" && (event.format === "memo" || event.format === "pitch")) task.completedAt ??= event.occurredAt;
  }
  const first = [...tasks].filter(([, task]) => task.startedAt).sort((a, b) => Date.parse(a[1].startedAt!) - Date.parse(b[1].startedAt!))[0];
  const deadlineMs = first ? Date.parse(first[1].startedAt!) + 7 * DAY_MS : undefined;
  const completed = first?.[1].completedAt;
  const activatedAt = completed && Date.parse(completed) >= Date.parse(first[1].startedAt!) && Date.parse(completed) <= deadlineMs! ? completed : null;
  return {
    taskCount: tasks.size, startedTaskCount: [...tasks.values()].filter((task) => task.startedAt).length,
    flowCompletedTaskCount: [...tasks.values()].filter((task) => task.completedAt).length, failedEventCount, cancelledEventCount,
    durationSampleCount: [...samples.values()].reduce((count, values) => count + values.length, 0),
    durationSamplesByType: Object.fromEntries([...samples].map(([type, values]) => [type, { count: values.length, meanMs: values.reduce((sum, value) => sum + value, 0) / values.length }])),
    firstTaskActivation: { scope: "first_observed_task", taskId: first?.[0] ?? null, startedAt: first?.[1].startedAt ?? null,
      deadline: deadlineMs === undefined ? null : new Date(deadlineMs).toISOString(), activatedAt,
      status: !first ? "not_started" : activatedAt ? "activated" : now < deadlineMs! ? "pending" : "not_observed" },
    usageCost: null,
  };
}
