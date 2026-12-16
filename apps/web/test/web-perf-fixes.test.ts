import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import * as core from "@mindmap/core";
import { createDocument, createSheet, createTopic, getTemplate } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { shouldMountEditableEditor } from "../src/drafts/editor-mount-gate.js";
import { SUPPORTED_IMPORT_EXTENSIONS } from "../src/file-import-constants.js";
import { SUPPORTED_IMPORT_EXTENSIONS as REEXPORTED_IMPORT_EXTENSIONS } from "../src/file-import.js";
import * as persistence from "../src/persistence.js";
import {
  clearLocalAiChatCache,
  createMapAiChatPersistence,
  markFreshLocalAiChatMap,
  resetAiChatStorageForTests,
  seedLocalAiChatCache,
} from "../src/drafts/ai-chat.js";
import { CollabSession } from "../src/drafts/collab.js";
import * as docFeatures from "../src/drafts/document-features.js";
import { DraftWorkspace, type SyncState } from "../src/drafts/workspace.js";
import { CloudError } from "../src/drafts/cloud.js";

describe("Home AI cold-start waterfall elimination", () => {
  beforeEach(() => {
    resetAiChatStorageForTests();
  });

  afterEach(() => {
    resetAiChatStorageForTests();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("mounts EditableEditor immediately for non-sourceTask prompts on localOnly maps while gating sourceTask and existing maps", () => {
    // Non-sourceTask prompt on a brand-new localOnly map mounts immediately before cloud PUT finishes
    expect(
      shouldMountEditableEditor({
        hasInitial: true,
        hasEditorAdapter: true,
        consumedInitialRequest: false,
        initialPayload: { prompt: "Build a product roadmap" },
        workspaceReady: false,
        localOnly: true,
      }),
    ).toBe(true);

    // sourceTask prompt MUST wait for workspaceReady so server-side authorizeSourceTask sees the map row
    expect(
      shouldMountEditableEditor({
        hasInitial: true,
        hasEditorAdapter: true,
        consumedInitialRequest: false,
        initialPayload: {
          prompt: "Compare vendor proposals",
          sourceTask: {
            version: 1,
            taskId: "task-1",
            mapId: "11111111-1111-4111-8111-111111111111",
            mode: "sources_only",
            selectionHash: "a".repeat(64),
            sources: [],
          },
        },
        workspaceReady: false,
        localOnly: true,
      }),
    ).toBe(false);

    // Non-localOnly existing map with queued AI prompt still waits for workspaceReady
    expect(
      shouldMountEditableEditor({
        hasInitial: true,
        hasEditorAdapter: true,
        consumedInitialRequest: false,
        initialPayload: { prompt: "Summarize existing map" },
        workspaceReady: false,
        localOnly: false,
      }),
    ).toBe(false);

    // Once workspaceReady is true (or initial request is consumed), mounting is enabled
    expect(
      shouldMountEditableEditor({
        hasInitial: true,
        hasEditorAdapter: true,
        consumedInitialRequest: false,
        initialPayload: {
          prompt: "Compare vendor proposals",
          sourceTask: {
            version: 1,
            taskId: "task-1",
            mapId: "11111111-1111-4111-8111-111111111111",
            mode: "sources_only",
            selectionHash: "a".repeat(64),
            sources: [],
          },
        },
        workspaceReady: true,
        localOnly: false,
      }),
    ).toBe(true);
  });

  it("skips unnecessary GET /api/mindmaps/:id/ai-chat on freshly created or seeded maps once, then resumes normal remote loads", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const fetchSpy = vi.fn(async () =>
      Response.json({ messages: [{ id: "remote-1", role: "assistant", content: "Remote reply" }] }),
    );
    vi.stubGlobal("fetch", fetchSpy);

    const owner = "owner-cold-start";
    const freshEmptyId = "11111111-1111-4111-8111-111111111111";
    markFreshLocalAiChatMap(owner, freshEmptyId);

    const emptyPersistence = createMapAiChatPersistence(owner, freshEmptyId, false);
    const firstLoad = await emptyPersistence.loadRemote!();
    expect(firstLoad).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Consumed once: subsequent loadRemote hits network normally
    const secondLoad = await emptyPersistence.loadRemote!();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(secondLoad).toMatchObject([{ id: "remote-1", content: "Remote reply" }]);

    // Seeded try-handoff map returns seeded messages immediately without GET, while keeping pending flag for flushPending
    fetchSpy.mockClear();
    const seededId = "22222222-2222-4222-8222-222222222222";
    seedLocalAiChatCache(owner, seededId, [{ id: "seed-msg", role: "user", content: "Imported prompt" }]);
    const seededPersistence = createMapAiChatPersistence(owner, seededId, false);
    const seededLoad = await seededPersistence.loadRemote!();
    expect(seededLoad).toMatchObject([{ id: "seed-msg", content: "Imported prompt" }]);
    expect(fetchSpy).not.toHaveBeenCalled();

    clearLocalAiChatCache(owner, freshEmptyId);
    clearLocalAiChatCache(owner, seededId);
  });
});

describe("DraftWorkspace & CollabSession redundant per-edit work elimination", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("deduplicates consecutive identical pending status emissions while still re-emitting unsynced error details", async () => {
    const id = "33333333-3333-4333-8333-333333333333";
    const baseDoc = getTemplate("blank-organic").create();
    const statuses: SyncState[] = [];
    const storage = {
      loadLocal: vi.fn(async () => ({ document: baseDoc, revision: 1, dirty: false })),
      saveLocal: vi.fn(async () => {}),
      readCloud: vi.fn(async () => ({ revision: 1, document: baseDoc })),
      writeCloud: vi.fn(async (_owner: string, _id: string, rev: number) => rev + 1),
    };
    const ws = new DraftWorkspace("alice", id, vi.fn(), (s) => statuses.push(s), vi.fn(), storage);
    await ws.start();
    statuses.length = 0;

    // Rapid consecutive edits should only emit "pending" once instead of per keystroke/wave
    for (let i = 0; i < 10; i += 1) {
      const edited = {
        ...baseDoc,
        sheets: [{ ...baseDoc.sheets[0], title: `Edit ${i}` }],
      };
      ws.edit(edited);
    }
    expect(statuses).toHaveLength(1);
    expect(statuses[0].status).toBe("pending");

    // Distinct error details on unsynced states are never suppressed
    storage.writeCloud.mockRejectedValueOnce(new CloudError(503, "Gateway timeout 1"));
    await ws.sync();
    expect(statuses.at(-1)?.status).toBe("unsynced");
    expect(statuses.at(-1)?.detail).toBe("Gateway timeout 1");

    storage.readCloud.mockRejectedValueOnce(new CloudError(503, "Gateway timeout 2"));
    await ws.sync();
    expect(statuses.at(-1)?.status).toBe("unsynced");
    expect(statuses.at(-1)?.detail).toBe("Gateway timeout 2");

    ws.close();
  });

  it("uses cachedDocumentDigest in DraftWorkspace so repeated sync checks hit the WeakMap in O(1)", async () => {
    const id = "44444444-4444-4444-8444-444444444444";
    const doc = getTemplate("blank-organic").create();
    const cachedSpy = vi.spyOn(persistence, "cachedDocumentDigest");
    const storage = {
      loadLocal: vi.fn(async () => ({ document: doc, revision: 1, dirty: false })),
      saveLocal: vi.fn(async () => {}),
      readCloud: vi.fn(async () => ({ revision: 2, document: doc })),
      writeCloud: vi.fn(async (_owner: string, _id: string, rev: number) => rev + 1),
    };
    const ws = new DraftWorkspace("alice", id, vi.fn(), vi.fn(), vi.fn(), storage);
    await ws.start();
    expect(cachedSpy).toHaveBeenCalledWith(doc);
    ws.close();
  });

  it("defers sourceEvidenceProjection and BroadcastChannel delta export during AI bursts and coalesces on settle", async () => {
    vi.useFakeTimers();
    const id = "55555555-5555-4555-8555-555555555555";
    const doc = createDocument([
      createSheet("s1", "Roadmap", createTopic("root", "Roadmap", { children: [createTopic("b1", "Phase 1")] })),
    ]);
    const adapter = new LoroSyncAdapter(doc, 1n);
    const peer = LoroSyncAdapter.fromSnapshot(adapter.exportSnapshot(), 2n);

    const packets: Array<{ kind: string; updateB64?: string }> = [];
    class FakeChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage(packet: { kind: string; updateB64?: string }) {
        packets.push(structuredClone(packet));
      }
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);

    const posted: string[] = [];
    let seq = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: unknown, init?: RequestInit) => {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { updateB64?: string };
          if (body.updateB64) {
            posted.push(body.updateB64);
            seq += 1;
            return Response.json({ seq, peers: [] });
          }
          return Response.json({ seq: 0, peers: [] });
        }
        return Response.json({ latestSeq: seq, updates: [], peers: [] });
      }),
    );

    const projectionSpy = vi.spyOn(docFeatures, "sourceEvidenceProjection");
    const exportUpdatesSpy = vi.spyOn(adapter, "exportUpdates");

    const session = new CollabSession("owner", id, "Owner", adapter, false, vi.fn(), crypto.randomUUID(), 0, 1, vi.fn(), false, doc);
    session.start();
    projectionSpy.mockClear();
    exportUpdatesSpy.mockClear();
    packets.length = 0;

    // Activate AI streaming burst and apply 12 rapid AI topic waves
    session.setAiBurstActive(true);
    for (let i = 0; i < 12; i += 1) {
      adapter.applyCommand({
        type: "topic/setNote",
        sheetId: "s1",
        topicId: "b1",
        text: `Streaming wave ${i}`,
      });
    }

    // Zero full-tree projections, zero Loro delta exports, and zero BroadcastChannel update packets while burst is active!
    expect(projectionSpy).not.toHaveBeenCalled();
    expect(exportUpdatesSpy).not.toHaveBeenCalled();
    expect(packets.filter((p) => p.kind === "update")).toHaveLength(0);

    // End AI burst -> flushes a single coalesced delta to BroadcastChannel and schedules a single POST
    session.setAiBurstActive(false);
    expect(projectionSpy).toHaveBeenCalledTimes(1);
    expect(exportUpdatesSpy).toHaveBeenCalledTimes(1);
    const updatePackets = packets.filter((p) => p.kind === "update");
    expect(updatePackets).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(250);
    expect(posted).toHaveLength(1);
    expect(peer.importUpdates(Buffer.from(posted[0], "base64"))).toBe(true);
    expect(peer.getDocument()).toEqual(adapter.getDocument());

    session.close();
    void core;
  });

  it("holds sourceTask metadata added mid-burst when checkpoint save calls queueWatermark before setAiBurstActive(false)", () => {
    vi.useFakeTimers();
    const id = "66666666-6666-4666-8666-666666666666";
    const doc = createDocument([
      createSheet("s1", "Decision", createTopic("root", "Decision", { children: [createTopic("b1", "Option A")] })),
    ]);
    const adapter = new LoroSyncAdapter(doc, 1n);
    const packets: Array<{ kind: string; updateB64?: string }> = [];
    class FakeChannel {
      onmessage: ((event: MessageEvent) => void) | null = null;
      postMessage(packet: { kind: string; updateB64?: string }) {
        packets.push(structuredClone(packet));
      }
      close() {}
    }
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ latestSeq: 0, updates: [], peers: [] })));

    const session = new CollabSession("owner", id, "Owner", adapter, false, vi.fn(), crypto.randomUUID(), 0, 1, vi.fn(), false, doc);
    session.start();
    packets.length = 0;

    session.setAiBurstActive(true);
    adapter.applyCommand({
      type: "sheet/setSourceTask",
      sheetId: "s1",
      sourceTask: { version: 1, taskId: "task-burst", selectionHash: "b".repeat(64), mode: "sources_only" },
    });

    const watermark = session.queueWatermark();
    expect(watermark).toBeGreaterThan(0);
    expect(packets.filter((p) => p.kind === "update")).toHaveLength(0);

    session.setAiBurstActive(false);
    // Held until checkpoint ACK!
    expect(packets.filter((p) => p.kind === "update")).toHaveLength(0);

    const snapshotB64 = Buffer.from(adapter.exportSnapshot()).toString("base64");
    session.saved(2, watermark, adapter.getDocument(), snapshotB64);
    expect(packets.filter((p) => p.kind === "update")).toHaveLength(1);

    session.close();
  });
});

describe("Code-splitting & bundle import invariants", () => {
  it("keeps SUPPORTED_IMPORT_EXTENSIONS isolated from file-import.ts and avoids static ReadOnlyMap / file-import imports", () => {
    expect(SUPPORTED_IMPORT_EXTENSIONS).toEqual(REEXPORTED_IMPORT_EXTENSIONS);

    const workspaceAppSrc = readFileSync(
      fileURLToPath(new URL("../src/WorkspaceApp.tsx", import.meta.url)),
      "utf8",
    );
    expect(workspaceAppSrc).not.toMatch(/from\s+["']\.\/file-import\.js["']/);
    expect(workspaceAppSrc).toMatch(/from\s+["']\.\/file-import-constants\.js["']/);
    expect(workspaceAppSrc).toMatch(/import\(["']\.\/file-import\.js["']\)/);

    const editorWorkspaceSrc = readFileSync(
      fileURLToPath(new URL("../src/EditorWorkspace.tsx", import.meta.url)),
      "utf8",
    );
    expect(editorWorkspaceSrc).not.toMatch(/import\s+\{\s*ReadOnlyMap\s*\}\s+from\s+["']\.\/ReadOnlyMap\.js["']/);
    expect(editorWorkspaceSrc).toMatch(/import\(["']\.\/ReadOnlyMap\.js["']\)/);
  });
});
