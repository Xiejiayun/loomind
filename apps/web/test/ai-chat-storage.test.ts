import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import type { AiChatMessage } from "@mindmap/editor";
import { createDocument, createSheet, createTopic } from "@mindmap/core";
import { buildAiProposals } from "../../../packages/ai/src/proposals.js";
import {
  clearLocalAiChatCache,
  clearLocalAiChatCaches,
  clearOwnerSyncedAiChatCaches,
  createMapAiChatPersistence,
  readLocalAiChatCache,
  readLocalAiChatCacheAsync,
  resetAiChatStorageForTests,
  seedLocalAiChatCache,
} from "../src/drafts/ai-chat.js";

function createMemoryLocalStorage() {
  const store = new Map<string, string>();
  return {
    store,
    api: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
    },
  };
}

describe("AI chat IndexedDB storage + legacy migration", () => {
  it("keeps local proposal review state after cloud hydration without uploading its private patch", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    const sheet = createSheet("sheet", "Decision", createTopic("root", "Option A"));
    const proposal = buildAiProposals(createDocument([sheet]), sheet.id, [{ kind: "setTitle", targetTopicId: "root", title: "Private proposed revision" }])[0];
    proposal.status = "rejected";
    const message: AiChatMessage = { id: "local-review", role: "assistant", content: "Review this proposal", sourceTaskId: "task-a", requestPrompt: "Revise it", requestAction: "chat", proposals: [proposal] };
    const { proposals: _local, ...remote } = message;
    let uploaded = "";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === "POST") { uploaded = String(init.body); return Response.json({ saved: 1 }); }
      return Response.json({ messages: [remote] });
    }));
    await createMapAiChatPersistence("reviewer", "map").saveMessages([message]);
    expect(uploaded).not.toContain("Private proposed revision");
    resetAiChatStorageForTests();
    const restored = await createMapAiChatPersistence("reviewer", "map").loadRemote!();
    expect(restored?.[0].proposals?.[0].status).toBe("rejected");
    expect(restored?.[0].proposals?.[0].precondition).toEqual(proposal.precondition);
    expect((await readLocalAiChatCacheAsync("reviewer", "map"))[0].proposals).toEqual([proposal]);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ messages: [{ ...remote, sourceTaskId: "other-task" }] })));
    expect((await createMapAiChatPersistence("reviewer", "map").loadRemote!())?.[0].proposals).toBeUndefined();
  });
  beforeEach(() => {
    resetAiChatStorageForTests();
  });

  afterEach(() => {
    resetAiChatStorageForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("persists rich intent/pivot messages in IndexedDB and avoids bloating localStorage", async () => {
    const idb = new IDBFactory();
    const ls = createMemoryLocalStorage();
    vi.stubGlobal("indexedDB", idb);
    vi.stubGlobal("localStorage", ls.api);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ saved: 1 })));

    const persistence = createMapAiChatPersistence("owner-idb", "22222222-2222-4222-8222-222222222222", false);
    const messages: AiChatMessage[] = [
      { id: "m-user", role: "user", content: "Plan Q3 launch" },
      {
        id: "m-ai",
        role: "assistant",
        content: "Created timeline roadmap",
        intentSpec: {
          topic: "Q3 Launch",
          goalSummary: "Phased launch roadmap",
          inputKind: "topic_seed",
          goalArchetype: "execution_plan",
          recommendedStructure: "timeline",
          granularity: "deep_actionable",
          audienceAndTone: { tone: "actionable" },
          groundingPolicy: "none",
          constraints: { includeTasks: true },
          ambiguity: { score: 0.15, assumptions: [] },
          routeTier: "A",
        },
        pivotSuggestions: [
          {
            id: "pivot-risk",
            label: "Add risks",
            kind: "pivot_angle",
            prompt: "Add risks and mitigations",
            goalArchetype: "root_cause",
            structure: "matrix",
          },
        ],
      },
    ];

    await persistence.saveMessages(messages);

    // localStorage stays empty because IndexedDB succeeded
    expect(ls.store.size).toBe(0);

    // Simulate reload: clear memory cache only (keeping same IDBFactory)
    resetAiChatStorageForTests();
    const persisted = await readLocalAiChatCacheAsync("owner-idb", "22222222-2222-4222-8222-222222222222");
    expect(persisted).toHaveLength(2);
    expect(persisted[1].intentSpec?.recommendedStructure).toBe("timeline");
    expect(persisted[1].pivotSuggestions?.[0]?.id).toBe("pivot-risk");

    // Sync loadCached() now returns the hydrated messages
    expect(readLocalAiChatCache("owner-idb", "22222222-2222-4222-8222-222222222222")).toHaveLength(2);

    // Clear removes from both memory and IndexedDB
    await persistence.clearMessages();
    resetAiChatStorageForTests();
    expect(await readLocalAiChatCacheAsync("owner-idb", "22222222-2222-4222-8222-222222222222")).toEqual([]);
  });

  it("migrates legacy localStorage records into IndexedDB on read and removes legacy keys", async () => {
    const idb = new IDBFactory();
    const ls = createMemoryLocalStorage();
    vi.stubGlobal("indexedDB", idb);
    vi.stubGlobal("localStorage", ls.api);

    const owner = "owner-legacy";
    const mapId = "33333333-3333-4333-8333-333333333333";
    const legacyKey = `loomind:ai-chat:v1:${owner}:${mapId}`;
    ls.store.set(legacyKey, JSON.stringify([{ id: "old-1", role: "user", content: "Legacy turn" }]));
    ls.store.set(`${legacyKey}:pending`, "1");

    const migrated = await readLocalAiChatCacheAsync(owner, mapId);
    expect(migrated).toHaveLength(1);
    expect(migrated[0].content).toBe("Legacy turn");
    // Legacy keys are cleaned up once migrated to IndexedDB
    expect(ls.store.has(legacyKey)).toBe(false);
    expect(ls.store.has(`${legacyKey}:pending`)).toBe(false);

    // After memory reset, record is still available in IndexedDB
    resetAiChatStorageForTests();
    const fromIdb = await readLocalAiChatCacheAsync(owner, mapId);
    expect(fromIdb).toHaveLength(1);
    expect(fromIdb[0].id).toBe("old-1");
  });

  it("flushes pending offline messages from IndexedDB once online", async () => {
    const idb = new IDBFactory();
    vi.stubGlobal("indexedDB", idb);
    const posted: Array<{ messages: Array<{ id: string }> }> = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
      posted.push(JSON.parse(String(init?.body)));
      return Response.json({ saved: 1 });
    }));

    const owner = "owner-offline";
    const mapId = "44444444-4444-4444-8444-444444444444";
    seedLocalAiChatCache(owner, mapId, [{ id: "seed-1", role: "user", content: "Seeded from try" }]);
    // Give fire-and-forget IDB seed a tick
    await new Promise((r) => setTimeout(r, 15));

    const persistence = createMapAiChatPersistence(owner, mapId, false);
    await persistence.flushPending!();
    expect(posted).toHaveLength(1);
    expect(posted[0].messages.map((m) => m.id)).toEqual(["seed-1"]);

    // Subsequent flush is a no-op
    await persistence.flushPending!();
    expect(posted).toHaveLength(1);

    clearLocalAiChatCache(owner, mapId);
  });

  it("removes only confirmed conversations from the selected account in a bulk purge", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ saved: 1 })));
    for (const [owner, id] of [["alice", "confirmed"], ["alice", "second"], ["alice", "restored"], ["bob", "confirmed"]]) {
      await createMapAiChatPersistence(owner, id).saveMessages([{ id, role: "user", content: "Offline draft" }]);
    }
    expect(await clearLocalAiChatCaches("alice", ["confirmed", "second"])).toBe(true);
    resetAiChatStorageForTests();
    for (const id of ["confirmed", "second"]) expect(await readLocalAiChatCacheAsync("alice", id)).toEqual([]);
    expect(await readLocalAiChatCacheAsync("alice", "restored")).toHaveLength(1);
    expect(await readLocalAiChatCacheAsync("bob", "confirmed")).toHaveLength(1);
  });

  it("falls back gracefully to localStorage when indexedDB is unavailable", async () => {
    const ls = createMemoryLocalStorage();
    vi.stubGlobal("indexedDB", undefined);
    vi.stubGlobal("localStorage", ls.api);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ saved: 1 })));

    const owner = "owner-fallback";
    const mapId = "55555555-5555-4555-8555-555555555555";
    const persistence = createMapAiChatPersistence(owner, mapId, false);
    await persistence.saveMessages([{ id: "fb-1", role: "user", content: "Fallback turn" }]);

    expect(ls.store.size).toBe(1);
    resetAiChatStorageForTests();
    expect(readLocalAiChatCache(owner, mapId)).toHaveLength(1);
  });

  it("purges synced local AI chat caches at sign-out while preserving unsynced offline turns and other accounts", async () => {
    vi.stubGlobal("indexedDB", new IDBFactory());
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ saved: 1 })));

    await createMapAiChatPersistence("alice", "synced-map").saveMessages([
      { id: "m1", role: "user", content: "Private synced conversation" },
    ]);
    await createMapAiChatPersistence("bob", "bob-map").saveMessages([
      { id: "m2", role: "user", content: "Bob synced conversation" },
    ]);
    seedLocalAiChatCache("alice", "offline-pending-map", [
      { id: "m3", role: "user", content: "Unsynced offline draft turn" },
    ]);
    await new Promise((r) => setTimeout(r, 15));

    await clearOwnerSyncedAiChatCaches("alice");
    resetAiChatStorageForTests();

    expect(await readLocalAiChatCacheAsync("alice", "synced-map")).toEqual([]);
    expect((await readLocalAiChatCacheAsync("alice", "offline-pending-map")).map((m) => m.id)).toEqual(["m3"]);
    expect((await readLocalAiChatCacheAsync("bob", "bob-map")).map((m) => m.id)).toEqual(["m2"]);
  });
});
