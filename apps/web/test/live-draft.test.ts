import { afterEach, describe, expect, it, vi } from "vitest";
import { gunzipSync } from "node:zlib";
import { getTemplate } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { LiveDraft } from "../src/drafts/live-draft.js";
import { LIVE_KNOWN_HEADER, MAX_CHECKPOINT_B64 } from "../src/drafts/shared.js";
import { CollabSession } from "../src/drafts/collab.js";

function localSession() {
  const id = crypto.randomUUID();
  const open = vi.fn<(adapter: LoroSyncAdapter) => void>();
  const live = new LiveDraft(LoroSyncAdapter, "owner", id, "Owner", { open, peers: vi.fn(), refresh: vi.fn(), change: vi.fn() });
  const local = getTemplate("blank-organic").create();
  live.show(local);
  return { id, local, live, adapter: open.mock.calls[0][0], open };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("live draft recovery", () => {
  it("exports one snapshot per version for local recovery and cloud saves, with caller-owned bytes", async () => {
    vi.spyOn(CollabSession.prototype, "start").mockImplementation(() => {});
    const { live, id, adapter } = localSession();
    const exported = vi.spyOn(adapter, "exportSnapshot");
    const doc = adapter.getDocument();
    const first = live.captureHistory(doc)!;
    const expected = first.snapshot.slice();
    first.snapshot.fill(0);
    expect(live.captureHistory(doc)!.snapshot).toEqual(expected);
    const request = vi.fn(async (_url: unknown, init: RequestInit) => {
      const headers = new Headers(init.headers);
      const rawText = headers.get("Content-Encoding") === "gzip"
        ? gunzipSync(init.body as Uint8Array).toString("utf8")
        : String(init.body);
      const body = JSON.parse(rawText);
      expect(Buffer.from(body.checkpoint.snapshot, "base64")).toEqual(Buffer.from(expected));
      return Response.json({ revision: 1, room: body.checkpoint.room });
    });
    vi.stubGlobal("fetch", request);
    await live.write("owner", id, 0, doc);
    expect(exported).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    live.close();
  });

  it("invalidates snapshot cache on edit, undo, remote history and adapter replacement", () => {
    const { live, adapter, open } = localSession();
    const exported = vi.spyOn(adapter, "exportSnapshot");
    const capture = () => live.captureHistory(adapter.getDocument());
    capture(); capture();
    expect(exported).toHaveBeenCalledTimes(1);
    const sheet = adapter.getDocument().sheets[0];
    adapter.applyCommand({ type: "topic/setNote", sheetId: sheet.id, topicId: sheet.rootTopic.id, text: "New note" });
    capture(); capture();
    expect(exported).toHaveBeenCalledTimes(2);
    adapter.undo();
    capture();
    expect(exported).toHaveBeenCalledTimes(3);
    const peer = LoroSyncAdapter.fromSnapshot(exported.mock.results.at(-1)!.value);
    peer.applyCommand({ type: "topic/setNote", sheetId: sheet.id, topicId: sheet.rootTopic.id, text: "Remote note" });
    adapter.importUpdates(peer.exportUpdates(adapter.getVersion()));
    const history = capture()!;
    expect(exported).toHaveBeenCalledTimes(4);
    expect(LoroSyncAdapter.fromSnapshot(history.snapshot).getDocument()).toEqual(adapter.getDocument());
    const current = adapter.getDocument();
    live.show(current, history);
    const replacement = open.mock.calls.at(-1)![0];
    const nextExport = vi.spyOn(replacement, "exportSnapshot");
    live.captureHistory(replacement.getDocument());
    expect(nextExport).toHaveBeenCalledTimes(1);
    live.close();
  });

  it("keeps local edits when real snapshot content differs from the cloud JSON or cannot be decoded", async () => {
    const { live, id, local, adapter, open } = localSession();
    const different = new LoroSyncAdapter(getTemplate("quarterly-okr").create());
    for (const snapshot of [Buffer.from(different.exportSnapshot()).toString("base64"), "not a snapshot!"]) {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ revision: 1, document: local, checkpoint: { room: crypto.randomUUID(), cursor: 0, snapshot } })));
      await expect(live.read("owner", id)).rejects.toMatchObject({ status: 502 });
      expect(open).toHaveBeenCalledTimes(1);
      expect(adapter.getDocument()).toEqual(local);
    }
    live.close();
  });

  it("does not upload a truncated history or discard edits when a snapshot exceeds the cap", async () => {
    const { live, id, local, adapter } = localSession();
    const request = vi.fn();
    vi.stubGlobal("fetch", request);
    vi.spyOn(adapter, "exportSnapshot").mockReturnValueOnce(new Uint8Array(MAX_CHECKPOINT_B64 / 4 * 3 + 1));
    await expect(live.write("owner", id, 0, local)).rejects.toMatchObject({ status: 413 });
    expect(request).not.toHaveBeenCalled();
    expect(adapter.getDocument()).toEqual(local);
    live.close();
  });

  it("coalesces bursts of small local deltas into a single collab POST", async () => {
    vi.useFakeTimers();
    try {
      const id = crypto.randomUUID();
      const doc = getTemplate("blank-organic").create();
      const adapter = new LoroSyncAdapter(doc, 1n);
      const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);
      const postedDeltas: string[] = [];
      let seq = 0;
      vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { updateB64?: string };
          if (body.updateB64) {
            postedDeltas.push(body.updateB64);
            seq += 1;
            return Response.json({ seq, peers: [] });
          }
          return Response.json({ seq: 0, peers: [] });
        }
        return Response.json({ latestSeq: seq, updates: [], peers: [] });
      }));
      const session = new CollabSession("owner", id, "Owner", adapter, false, vi.fn(), crypto.randomUUID(), 0, 1, vi.fn());
      session.start();
      for (let i = 0; i < 6; i += 1) {
        adapter.applyCommand({ type: "topic/setNote", sheetId: doc.activeSheetId, topicId: "b1", text: `Burst ${i}` });
      }
      await vi.advanceTimersByTimeAsync(350);
      expect(postedDeltas).toHaveLength(1);
      expect(peer.importUpdates(Buffer.from(postedDeltas[0], "base64"))).toBe(true);
      expect(peer.getDocument()).toEqual(adapter.getDocument());
      session.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("opens directly from cached binary synced checkpoint and honors conditional 304 without remounting", async () => {
    vi.spyOn(CollabSession.prototype, "start").mockImplementation(() => {});
    const id = crypto.randomUUID();
    const room = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    const snapshot = new LoroSyncAdapter(doc).exportSnapshot();
    const open = vi.fn<(adapter: LoroSyncAdapter) => void>();
    const live = new LiveDraft(LoroSyncAdapter, "owner", id, "Owner", { open, peers: vi.fn(), refresh: vi.fn(), change: vi.fn() });

    live.show(doc, undefined, { room, cursor: 4, snapshot }, 2);
    expect(open).toHaveBeenCalledTimes(1);
    expect(live.session?.room).toBe(room);
    expect(live.session?.cursor).toBe(4);

    const request = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get(LIVE_KNOWN_HEADER)).toBe(`2:${room}`);
      return new Response(null, { status: 304 });
    });
    vi.stubGlobal("fetch", request);

    const res = await live.read("owner", id, true);
    expect(res).toEqual({ revision: 2, document: doc, notModified: true });
    expect(open).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledTimes(1);
    live.close();
  });
});
