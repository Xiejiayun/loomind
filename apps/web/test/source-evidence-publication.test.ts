import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDocument, createRichText, createSheet, createTopic, type MindmapDocument } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { LiveDraft } from "../src/drafts/live-draft.js";

type Packet = { kind: string; updateB64?: string };
type PutBody = MindmapDocument & { checkpoint: { room: string; cursor: number; snapshot: string } };

function document() { return createDocument([createSheet("s", "Decision", createTopic("root", "Decision", { children: [createTopic("a", "Original")] }))]); }
function marker(taskId: string) { return { version: 1 as const, taskId, selectionHash: "a".repeat(64), mode: "sources_only" as const }; }
function setTask(adapter: LoroSyncAdapter, taskId: string) { adapter.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: marker(taskId) }); }
function setNote(adapter: LoroSyncAdapter, text: string) { adapter.applyCommand({ type: "topic/setNote", sheetId: "s", topicId: "a", text }); }
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
function decode(packet: Packet) {
  return LoroSyncAdapter.fromSnapshot(Buffer.from(packet.updateB64!, "base64")).getDocument();
}

const sessions: LiveDraft[] = [];
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  sessions.splice(0).forEach((live) => live.close());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function fixture(initial = document(), connected = true) {
  const id = crypto.randomUUID(), room = crypto.randomUUID();
  const packets: Packet[] = [], posted: string[] = [], puts: PutBody[] = [];
  const baseline = new LoroSyncAdapter(initial);
  const originalSnapshot = baseline.exportSnapshot();
  const remote: { revision: number; document: MindmapDocument; checkpoint: PutBody["checkpoint"] } = { revision: 1, document: initial, checkpoint: { room, cursor: 0, snapshot: Buffer.from(originalSnapshot).toString("base64") } };
  let put: (body: PutBody) => Promise<Response> = async (body) => Response.json({ revision: puts.length + (connected ? 1 : 0), room: body.checkpoint.room });
  let post: (update: string) => Promise<Response> = async () => Response.json({ seq: posted.length, peers: [] });
  class Channel {
    onmessage: ((event: MessageEvent) => void) | null = null;
    postMessage(packet: Packet) { packets.push(structuredClone(packet)); }
    close() {}
  }
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "PUT") {
      const body = JSON.parse(String(init.body)) as PutBody;
      puts.push(body);
      return put(body);
    }
    if (init?.method === "POST") {
      const body = JSON.parse(String(init.body)) as { updateB64?: string };
      if (body.updateB64) { posted.push(body.updateB64); return post(body.updateB64); }
      return Response.json({ seq: 0, peers: [] });
    }
    return Response.json(String(url).includes("/collab") ? { revision: 1, latestSeq: 0, updates: [], peers: [] } : remote);
  }));
  let adapter!: LoroSyncAdapter;
  const live = new LiveDraft(LoroSyncAdapter, "owner", id, "Owner", {
    open: (opened) => { adapter = opened; }, peers: vi.fn(), refresh: vi.fn(), change: vi.fn(),
  });
  sessions.push(live);
  if (connected) live.show(initial, undefined, { room, cursor: 0, snapshot: originalSnapshot }, 1);
  else live.show(initial);
  return {
    id, live, packets, posted, puts, remote,
    get adapter() { return adapter; },
    updates: () => packets.filter((packet) => packet.kind === "update"),
    setPut: (handler: typeof put) => { put = handler; },
    setPost: (handler: typeof post) => { post = handler; },
  };
}

describe("source evidence publication after checkpoint acknowledgement", () => {
  it.each(["configure", "import", "restore"] as const)("holds %s metadata and later edits on both transports until its saved snapshot", async (entry) => {
    const f = fixture();
    setNote(f.adapter, "Queued ordinary edit 1");
    setNote(f.adapter, "Queued ordinary edit 2");
    f.packets.length = 0;
    if (entry === "configure") setTask(f.adapter, "task-a");
    else {
      const next = structuredClone(f.adapter.getDocument());
      next.sheets[0].sourceTask = marker(`task-${entry}`);
      f.adapter.replaceDocument(next);
    }
    setNote(f.adapter, "After metadata");
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]); // The coalescer must not export fresh held state from the adapter.
    const saved = f.adapter.getDocument();
    await f.live.write("owner", f.id, 1, saved);
    expect(f.updates()).toHaveLength(1);
    expect(f.updates()[0].updateB64).toBe(f.puts[0].checkpoint.snapshot);
    expect(decode(f.updates()[0])).toEqual(saved);
    await vi.advanceTimersByTimeAsync(350);
    expect(f.posted).toEqual([]); // The persisted prefix is already covered by the checkpoint.
  });

  it("publishes the final saved snapshot when metadata is added and undone, never the transient frames", async () => {
    const f = fixture();
    setTask(f.adapter, "temporary-task");
    f.adapter.undo();
    expect(f.adapter.getDocument().sheets[0].sourceTask).toBeUndefined();
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]);
    await f.live.write("owner", f.id, 1, f.adapter.getDocument());
    expect(f.updates()).toHaveLength(1);
    expect(decode(f.updates()[0]).sheets[0].sourceTask).toBeUndefined();
  });

  it("ACK A releases only A while B and later ordinary edits wait for their own checkpoint", async () => {
    const f = fixture();
    const ack = deferred<Response>();
    f.setPut(() => ack.promise);
    setTask(f.adapter, "task-a");
    const a = f.adapter.getDocument();
    const savingA = f.live.write("owner", f.id, 1, a);
    setTask(f.adapter, "task-b");
    setNote(f.adapter, "B is still unsaved");
    ack.resolve(Response.json({ revision: 2, room: f.puts[0].checkpoint.room }));
    await savingA;
    expect(f.updates()).toHaveLength(1);
    expect(decode(f.updates()[0])).toEqual(a);
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toHaveLength(1);
    expect(f.posted).toEqual([]);
    f.setPut(async (body) => Response.json({ revision: 3, room: body.checkpoint.room }));
    const b = f.adapter.getDocument();
    await f.live.write("owner", f.id, 2, b);
    expect(f.updates()).toHaveLength(2);
    expect(decode(f.updates()[1])).toEqual(b);
  });

  it.each(["offline", "missing-ack"] as const)("keeps %s edits local and recoverable until a verified save response", async (failure) => {
    const f = fixture();
    setTask(f.adapter, "task-a");
    f.setPut(async () => {
      if (failure === "offline") throw new Error("offline");
      return Response.json({ error: "Save response unavailable" }, { status: 503 });
    });
    await expect(f.live.write("owner", f.id, 1, f.adapter.getDocument())).rejects.toMatchObject({ status: failure === "offline" ? 0 : 503 });
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]);
    const history = f.live.captureHistory(f.adapter.getDocument())!;
    expect(LoroSyncAdapter.fromSnapshot(history.snapshot).getDocument()).toEqual(f.adapter.getDocument());
    f.setPut(async (body) => Response.json({ revision: 2, room: body.checkpoint.room }));
    await f.live.write("owner", f.id, 1, f.adapter.getDocument());
    expect(f.updates()).toHaveLength(1);
  });

  it("keeps the hold after remote merges advance lastSentVersion or a remote saved baseline is observed", async () => {
    const f = fixture();
    const peer = LoroSyncAdapter.fromSnapshot(f.adapter.exportSnapshot());
    const baseVersion = peer.getVersion();
    setTask(f.adapter, "task-a");
    setNote(peer, "Remote note");
    expect(f.live.session!.applyRemoteBytes(peer.exportUpdates(baseVersion))).toBe(true);
    f.live.session!.observeSavedDocument(2, peer.getDocument());
    f.adapter.applyCommand({ type: "topic/setTitle", sheetId: "s", topicId: "a", title: createRichText("Local after remote") });
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]);
    f.setPut(async (body) => Response.json({ revision: 3, room: body.checkpoint.room }));
    await f.live.write("owner", f.id, 2, f.adapter.getDocument());
    expect(decode(f.updates()[0])).toEqual(f.adapter.getDocument());
    expect(decode(f.updates()[0]).sheets[0].sourceTask?.taskId).toBe("task-a");
    expect(decode(f.updates()[0]).sheets[0].rootTopic.children[0].note?.text).toBe("Remote note");
  });

  it("connects after the first save using ACK A as baseline even when the adapter already contains B", async () => {
    const f = fixture(document(), false);
    const ack = deferred<Response>();
    f.setPut(() => ack.promise);
    setTask(f.adapter, "task-a");
    const a = f.adapter.getDocument();
    const savingA = f.live.write("owner", f.id, 0, a);
    setTask(f.adapter, "task-b");
    ack.resolve(Response.json({ revision: 1, room: f.puts[0].checkpoint.room }));
    await savingA;
    expect(f.updates()).toHaveLength(1);
    expect(decode(f.updates()[0])).toEqual(a);
    await vi.advanceTimersByTimeAsync(350);
    expect(f.posted).toEqual([]);
    f.setPut(async (body) => Response.json({ revision: 2, room: body.checkpoint.room }));
    await f.live.write("owner", f.id, 1, f.adapter.getDocument());
    expect(f.updates()).toHaveLength(2);
    expect(decode(f.updates()[1]).sheets[0].sourceTask?.taskId).toBe("task-b");
  });

  it("does not publish a late ACK after a newer saved projection removed its metadata", async () => {
    const f = fixture();
    const ack = deferred<Response>();
    f.setPut(() => ack.promise);
    setTask(f.adapter, "task-a");
    const savingA = f.live.write("owner", f.id, 1, f.adapter.getDocument());
    const peer = LoroSyncAdapter.fromSnapshot(f.adapter.exportSnapshot());
    const before = peer.getVersion();
    peer.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: null });
    expect(f.live.session!.applyRemoteBytes(peer.exportUpdates(before))).toBe(true);
    f.live.session!.observeSavedDocument(3, peer.getDocument());
    ack.resolve(Response.json({ revision: 2, room: f.puts[0].checkpoint.room }));
    await savingA;
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]);
    // The local merged state is retained and can be acknowledged at a fresh CAS revision.
    expect(f.adapter.getDocument().sheets[0].sourceTask).toBeUndefined();
    f.setPut(async (body) => Response.json({ revision: 4, room: body.checkpoint.room }));
    await f.live.write("owner", f.id, 3, f.adapter.getDocument());
    expect(f.updates()).toHaveLength(1);
    expect(decode(f.updates()[0]).sheets[0].sourceTask).toBeUndefined();
    expect(f.live.session!.revision).toBe(4);
  });

  it.each(["first-save-read", "first-save-merge", "connected-read"] as const)("keeps the newer confirmed baseline after a late ACK during %s", async (entry) => {
    const connected = entry === "connected-read";
    const f = fixture(document(), connected);
    const ack = deferred<Response>();
    f.setPut(() => ack.promise);
    setTask(f.adapter, "obsolete-task");
    const savingA = f.live.write("owner", f.id, connected ? 1 : 0, f.adapter.getDocument());
    const peer = LoroSyncAdapter.fromSnapshot(Buffer.from(f.puts[0].checkpoint.snapshot, "base64"));
    peer.applyCommand({ type: "sheet/setSourceTask", sheetId: "s", sourceTask: null });
    f.remote.revision = 3;
    f.remote.document = peer.getDocument();
    f.remote.checkpoint = { room: f.puts[0].checkpoint.room, cursor: 0, snapshot: Buffer.from(peer.exportSnapshot()).toString("base64") };
    const newer = await f.live.read("owner", f.id);
    if (entry === "first-save-merge") expect(f.live.merge(newer)).toBe(true);
    const newerSession = f.live.session;
    ack.resolve(Response.json({ revision: connected ? 2 : 1, room: f.puts[0].checkpoint.room }));
    await savingA;
    await vi.advanceTimersByTimeAsync(350);
    expect(f.live.session!.revision).toBe(3);
    if (newerSession) expect(f.live.session).toBe(newerSession);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]);
    // A subsequent local change can still progress through a fresh checkpoint.
    setTask(f.adapter, "fresh-task");
    f.setPut(async (body) => Response.json({ revision: 4, room: body.checkpoint.room }));
    await f.live.write("owner", f.id, 3, f.adapter.getDocument());
    expect(f.updates()).toHaveLength(1);
    expect(decode(f.updates()[0]).sheets[0].sourceTask?.taskId).toBe("fresh-task");
    expect(f.live.session!.revision).toBe(4);
  });

  it("preserves local recovery and requests conflict handling when a newer read changed rooms before the first ACK", async () => {
    const f = fixture(document(), false);
    const ack = deferred<Response>();
    f.setPut(() => ack.promise);
    setTask(f.adapter, "local-task");
    const local = f.adapter.getDocument();
    const saving = f.live.write("owner", f.id, 0, local);
    f.remote.revision = 3; // Its independently created checkpoint belongs to another room.
    await f.live.read("owner", f.id);
    ack.resolve(Response.json({ revision: 1, room: f.puts[0].checkpoint.room }));
    await expect(saving).rejects.toMatchObject({ status: 409 });
    await vi.advanceTimersByTimeAsync(350);
    expect(f.live.session).toBeUndefined();
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]);
    expect(LoroSyncAdapter.fromSnapshot(f.live.captureHistory(local)!.snapshot).getDocument()).toEqual(local);
  });

  it("uses the authoritative remote document when connecting a recovered dirty draft", async () => {
    const f = fixture(document(), false);
    const remote = await f.live.read("owner", f.id);
    const dirty = structuredClone(remote.document!);
    dirty.sheets[0].sourceTask = marker("recovered-task");
    await f.live.keepLocal(remote, dirty);
    setNote(f.adapter, "Recovered local edit");
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toEqual([]);
    f.setPut(async (body) => Response.json({ revision: 2, room: body.checkpoint.room }));
    await f.live.write("owner", f.id, 1, f.adapter.getDocument());
    expect(decode(f.updates()[0]).sheets[0].sourceTask?.taskId).toBe("recovered-task");
  });

  it("continues ordinary collaboration when the evidence projection already matches the saved baseline", async () => {
    const initial = document();
    initial.sheets[0].sourceTask = marker("saved-task");
    const f = fixture(initial);
    setNote(f.adapter, "Ordinary edit");
    expect(f.updates()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(350);
    expect(f.posted).toHaveLength(1);
    expect(f.puts).toEqual([]);
  });

  it("does not release later held frames when a pre-existing collab POST finishes during a save", async () => {
    const f = fixture();
    const post = deferred<Response>();
    f.setPost(() => post.promise);
    setNote(f.adapter, "Ordinary 1");
    setNote(f.adapter, "Ordinary 2");
    const ack = deferred<Response>();
    f.setPut(() => ack.promise);
    const savingOrdinary = f.live.write("owner", f.id, 1, f.adapter.getDocument());
    await vi.advanceTimersByTimeAsync(350); // Coalesces queued frames while the PUT is in flight.
    expect(f.posted).toHaveLength(1);
    f.packets.length = 0;
    setTask(f.adapter, "later-task");
    ack.resolve(Response.json({ revision: 2, room: f.puts[0].checkpoint.room }));
    await savingOrdinary;
    post.resolve(Response.json({ seq: 1, peers: [] }));
    await vi.advanceTimersByTimeAsync(350);
    expect(f.updates()).toEqual([]);
    expect(f.posted).toHaveLength(1);
    f.setPut(async (body) => Response.json({ revision: 3, room: body.checkpoint.room }));
    await f.live.write("owner", f.id, 2, f.adapter.getDocument());
    expect(f.updates()).toHaveLength(1);
    expect(decode(f.updates()[0]).sheets[0].sourceTask?.taskId).toBe("later-task");
  });
});
