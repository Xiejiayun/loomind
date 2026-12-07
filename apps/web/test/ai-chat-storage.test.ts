import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import type { AiChatMessage } from "@mindmap/editor";
import {
  clearLocalAiChatCache,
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
});
