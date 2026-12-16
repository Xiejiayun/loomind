import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createDocument, createSheet, createTopic } from "@mindmap/core";
import { applyMigrations } from "./fixtures/migrations.js";
import { OWNER_HEADER } from "../src/drafts/shared.js";
import { handleBacklinks, handleKnowledgeSearch, queryKnowledgeForSubject, syncKnowledgeIndex } from "../worker/knowledge.js";
import type { BacklinkRecord, KnowledgeSearchHit } from "../worker/knowledge.js";

let platform: PlatformProxy<Env>;
let db: D1Database;
const timestamp = "2026-01-01T00:00:00.000Z";
const origin = "https://knowledge.test";
const mapId = (index: number) => index.toString(16).padStart(32, "0");

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)), persist: false, remoteBindings: false,
  });
  db = platform.env.DB;
  await applyMigrations(db);
});

afterAll(async () => { await platform?.dispose(); });

function addMap(id: string, owner: string) {
  return db.prepare("INSERT INTO mindmaps(id,owner,title,revision,document,updated_at) VALUES (?,?,?,1,'{}',?)")
    .bind(id, owner, id, timestamp);
}

function addTopic(id: string, topic: string, title: string) {
  return db.prepare("INSERT INTO mindmap_topic_index(mindmap_id,sheet_id,topic_id,title) VALUES (?,'sheet',?,?)").bind(id, topic, title);
}

async function search(owner: string, query: string, cursor?: string, limit = 8) {
  const url = new URL("/api/knowledge/search", origin);
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  if (cursor !== undefined) url.searchParams.set("cursor", cursor);
  const response = await handleKnowledgeSearch(new Request(url, { headers: { [OWNER_HEADER]: owner } }), platform.env, owner);
  return response.json() as Promise<{ results: KnowledgeSearchHit[]; nextCursor?: string; coverage: { scope: string; truncated?: boolean } }>;
}

async function backlinks(owner: string, target: string, cursor?: string) {
  const url = new URL(`/api/mindmaps/${target}/backlinks`, origin);
  if (cursor !== undefined) url.searchParams.set("cursor", cursor);
  const response = await handleBacklinks(new Request(url, { headers: { [OWNER_HEADER]: owner } }), platform.env, owner, target);
  return response.json() as Promise<{ backlinks: BacklinkRecord[]; nextCursor?: string }>;
}

describe("bounded knowledge discovery", () => {
  it("continues past a full window with zero short-token hits, even if the boundary row disappeared", async () => {
    const owner = "recent";
    const target = mapId(61);
    await db.batch([...Array.from({ length: 60 }, (_, index) => addMap(mapId(index + 1), owner)),
      addMap(target, "other"), db.prepare("INSERT INTO mindmap_members(mindmap_id, subject, role) VALUES (?, ?, 'viewer')").bind(target, owner),
      addTopic(target, "tail", "测试尾部")]);
    expect(await queryKnowledgeForSubject(db, owner, "测试", 8)).toEqual([]);
    const first = await search(owner, "测试");
    expect(first).toMatchObject({ results: [], coverage: { scope: "recent", mapsPerRequest: 60, topicsPerMap: 500 } });
    expect(first.nextCursor).toBeTruthy();
    expect(await search(owner, "测试")).toEqual(first);
    await expect(search(owner, "短词", first.nextCursor)).rejects.toMatchObject({ status: 400 });
    expect((await search(owner, "测试尾")).results).toMatchObject([{ mapId: target }]);
    await db.prepare("DELETE FROM mindmaps WHERE id = ?").bind(mapId(60)).run();
    const last = await search(owner, "测试", first.nextCursor);
    expect(last.results).toMatchObject([{ mapId: target, topicId: "tail" }]);
    expect(last.nextCursor).toBeUndefined();
    await db.prepare("DELETE FROM mindmap_members WHERE mindmap_id = ?").bind(target).run();
    expect((await search(owner, "测试", first.nextCursor)).results).toEqual([]);
  });

  it("rechecks visibility when the map membership changes between the two short-token reads", async () => {
    const id = mapId(105);
    const member = "changed-member";
    await db.batch([addMap(id, "original"), addTopic(id, "short", "变化"),
      db.prepare("INSERT INTO mindmap_members(mindmap_id, subject, role) VALUES (?, ?, 'viewer')").bind(id, member)]);
    expect(await queryKnowledgeForSubject(db, member, "变化")).toHaveLength(1);
    const statements: string[] = [];
    const changingDb = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "prepare") return Reflect.get(target, prop, receiver);
        return (sql: string) => {
          statements.push(sql);
          if (statements.length > 1) return target.prepare(sql);
          return { bind: (...params: unknown[]) => ({ all: async () => {
            const page = await target.prepare(sql).bind(...params).all();
            await db.prepare("DELETE FROM mindmap_members WHERE mindmap_id = ?").bind(id).run();
            return page;
          } }) };
        };
      },
    });
    expect(await queryKnowledgeForSubject(changingDb, member, "变化")).toEqual([]);
    expect(statements).toHaveLength(2);
    expect(statements[1]).toContain("LIKE");
  });

  it("does not turn storage failures into an empty or lower-quality search result", async () => {
    const transient = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "prepare") return Reflect.get(target, prop, receiver);
        return (sql: string) => sql.includes("mindmap_topic_fts MATCH")
          ? { bind: () => ({ all: async () => { throw new Error("D1_BUSY"); } }) }
          : target.prepare(sql);
      },
    });
    await expect(queryKnowledgeForSubject(transient, "unavailable", "Atlas")).rejects.toThrow("D1_BUSY");
  });

  it("keeps tied hits within a map reachable without applying an offset to re-ranked results", async () => {
    const owner = "ties";
    const id = mapId(101);
    await db.batch([addMap(id, owner), ...["测试百分比", "测试", "计划测试", "测试_", "测试%"].map((title, index) => addTopic(id, String(index), title))]);
    const first = await search(owner, "测试", undefined, 2);
    expect(first.nextCursor).toBeTruthy();
    expect(first.results.map((hit) => hit.topicId)).toEqual(["1", "0"]);
    const second = await search(owner, "测试", first.nextCursor, 2);
    expect(second.nextCursor).toBeTruthy();
    expect(await search(owner, "测试", first.nextCursor, 2)).toEqual(second);
    const last = await search(owner, "测试", second.nextCursor, 2);
    expect(last.nextCursor).toBeUndefined();
    expect([...first.results, ...second.results, ...last.results].map((hit) => hit.topicId).sort()).toEqual(["0", "1", "2", "3", "4"]);
    expect((await search(owner, "%")).results).toMatchObject([{ topicId: "4" }]);
    expect((await search(owner, "_")).results).toMatchObject([{ topicId: "3" }]);
  });

  it("paginates a fixed ranked FTS window without silently claiming it is the full text", async () => {
    const owner = "rank";
    const id = mapId(102);
    await db.batch([addMap(id, owner), ...Array.from({ length: 51 }, (_, index) => addTopic(id, String(index), index % 2 ? "Atlas AI" : "Atlas"))]);
    const first = await search(owner, "Atlas AI", undefined, 25);
    expect(first).toMatchObject({ coverage: { scope: "index", maxResults: 50, topicsPerMap: 500, truncated: true } });
    expect(first.results).toHaveLength(25);
    expect(first.nextCursor).toBeTruthy();
    const second = await search(owner, "Atlas AI", first.nextCursor, 25);
    expect(second.results).toHaveLength(25);
    expect(second.nextCursor).toBeUndefined();
    expect(new Set([...first.results, ...second.results].map((hit) => hit.topicId)).size).toBe(50);
    expect((await search(owner, "no-such-topic")).results).toEqual([]);
    await expect(search(owner, "AI", first.nextCursor)).rejects.toMatchObject({ status: 400 });
    await expect(search(owner, "Beacon", first.nextCursor)).rejects.toMatchObject({ status: 400 });
    await expect(search(owner, "Atlas AI", "invalid")).rejects.toMatchObject({ status: 400 });
  });

  it("publishes the 500/501 and 200/201 bounds and continues beyond 100 backlinks with the full key", async () => {
    const owner = "links";
    const id = mapId(103);
    const target = mapId(104);
    await db.batch([addMap(id, owner), addMap(target, owner)]);
    const children = Array.from({ length: 500 }, (_, index) => createTopic(`node:${index}`, `Link ${index}`,
      index < 201 ? { href: { kind: "mapTopic", mapId: target, target: "root" } } : {}));
    const doc = createDocument([createSheet("sheet~1", "Links", createTopic("root", "Root", { children }))]);
    expect(await syncKnowledgeIndex(db, id, doc, { revision: 1, saveToken: null })).toMatchObject({ inserted: 500 });
    const first = await backlinks(owner, target);
    expect(first).toMatchObject({ coverage: { linksPerMap: 200 } });
    expect(first.backlinks).toHaveLength(100);
    expect(first.nextCursor).toBeTruthy();
    const second = await backlinks(owner, target, first.nextCursor);
    expect(second.backlinks).toHaveLength(100);
    expect(second.nextCursor).toBeUndefined();
    expect(new Set([...first.backlinks, ...second.backlinks].map((item) => item.sourceTopicId)).size).toBe(200);
    await db.prepare("INSERT INTO mindmap_members(mindmap_id, subject, role) VALUES (?, 'reader', 'editor')").bind(id).run();
    expect((await backlinks("reader", target)).backlinks).toEqual(first.backlinks);
    await db.prepare("DELETE FROM mindmap_members WHERE mindmap_id = ?").bind(id).run();
    expect((await backlinks("reader", target, first.nextCursor)).backlinks).toEqual([]);
    await expect(backlinks(owner, target, "invalid")).rejects.toMatchObject({ status: 400 });
    await expect(backlinks(owner, id, first.nextCursor)).rejects.toMatchObject({ status: 400 });
  });

  it("matches non-adjacent multi-short-token CJK & acronym queries in bounded SQL", async () => {
    const owner = "multi-short";
    const id = mapId(108);
    await db.batch([
      addMap(id, owner),
      addTopic(id, "exact-both", "2026 Q3 预算与定价策略"),
      addTopic(id, "partial-one", "2026 Q3 预算草案"),
      addTopic(id, "acronym-both", "AI 驱动的 OKR 复盘框架"),
    ]);

    const cjkHits = await queryKnowledgeForSubject(db, owner, "预算 定价", 8);
    expect(cjkHits.map((h) => h.topicId)).toEqual(["exact-both"]);

    const acronymHits = await queryKnowledgeForSubject(db, owner, "AI OKR", 8);
    expect(acronymHits.map((h) => h.topicId)).toEqual(["acronym-both"]);
  });
});
