import { applyMigrations } from "./fixtures/migrations.js";
import { fileURLToPath } from "node:url";
import { SignJWT } from "jose";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createRichText, getTemplate } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import worker from "../worker/auth.js";
import { SESSION_TTL_SECONDS } from "../src/auth/shared.js";
import { OWNER_HEADER } from "../src/drafts/shared.js";
import { CollabSession, type CollabAccessChangeEvent, type CollabSyncMeta } from "../src/drafts/collab.js";

const origin = "https://team-collab.test";
const sessionSecret = "test-only-team-collab-session-secret-32-bytes";
let platform: PlatformProxy<Env>;
let env: Env;

async function signCookie(sub: string, email = `${sub}@example.test`): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const jwt = await new SignJWT({ email })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer(origin)
    .setAudience("__Host-loomind-session")
    .setSubject(sub)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + SESSION_TTL_SECONDS)
    .sign(new TextEncoder().encode(sessionSecret));
  return `__Host-loomind-session=${jwt}`;
}

async function api(
  path: string,
  method = "GET",
  cookie = "",
  body?: unknown,
  headers?: Record<string, string>,
): Promise<Response> {
  return worker.fetch(new Request(`${origin}/api/${path}`, {
    method,
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
}

async function createMap(ownerSub: string, cookie: string, title: string, workspaceId?: string) {
  const mapId = crypto.randomUUID();
  const doc = getTemplate("blank-organic").create();
  doc.sheets[0].title = title;
  doc.sheets[0].rootTopic.title = createRichText(title);
  const putRes = await api(`mindmaps/${mapId}`, "PUT", cookie, doc, {
    [OWNER_HEADER]: ownerSub,
    "If-Match": '"0"',
    ...(workspaceId ? { "X-Loomind-Workspace": workspaceId } : {}),
  });
  expect(putRes.status).toBe(200);
  return { mapId, doc, sheetId: doc.sheets[0].id, rootId: doc.sheets[0].rootTopic.id };
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  await applyMigrations(platform.env.DB);
  env = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    SESSION_SECRET: sessionSecret,
    GOOGLE_CLIENT_ID: "unit-client",
    TURNSTILE_SITE_KEY: "test-site",
    TURNSTILE_SECRET: "test-secret",
  } as unknown as Env;
}, 30_000);

afterAll(async () => {
  await platform?.dispose();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("CollabSession D1 write storm suppression, AI burst pause, viewport/presenting & live signals", () => {
  it("suppresses POST /collab delta spam on solo private maps (0 POSTs across rapid edits) and flushes immediately when shared", async () => {
    vi.useFakeTimers();
    const posts: Array<{ updateB64?: string; viewport?: unknown; presenting?: boolean }> = [];
    const broadcastPackets: Array<{ kind: string; updateB64?: string }> = [];
    vi.stubGlobal("BroadcastChannel", class {
      onmessage = null;
      postMessage(pkt: { kind: string; updateB64?: string }) { broadcastPackets.push(pkt); }
      close() {}
    });
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        const parsed = JSON.parse(String(init.body)) as { updateB64?: string; viewport?: unknown; presenting?: boolean };
        posts.push(parsed);
        return Response.json({ seq: parsed.updateB64 ? posts.length : 0, peers: [] });
      }
      return Response.json({ revision: 1, latestSeq: 0, updates: [], peers: [] });
    }));

    const initial = getTemplate("blank-organic").create();
    const adapter = new LoroSyncAdapter(initial);
    const sheetId = initial.sheets[0].id;
    const topicId = initial.sheets[0].rootTopic.id;

    const session = new CollabSession(
      "solo-user",
      crypto.randomUUID(),
      "Solo",
      adapter,
      false,
      () => {},
      crypto.randomUUID(),
      0,
      1,
      () => {},
      true,
      initial,
    );
    session.start();
    await vi.advanceTimersByTimeAsync(100);

    // Simulate 25 rapid edits & viewport pans on a solo private map.
    for (let i = 0; i < 25; i += 1) {
      adapter.applyCommand({ type: "topic/setTitle", sheetId, topicId, title: createRichText(`Draft ${i}`) });
      session.setLocalViewport({ x: i * 10, y: i * 5, scale: 1.2, sheetId });
      await vi.advanceTimersByTimeAsync(300);
    }

    // Same-browser tabs received instant BroadcastChannel updates, while D1 received ZERO POST /collab writes!
    expect(broadcastPackets.filter((p) => p.kind === "update")).toHaveLength(25);
    expect(posts).toHaveLength(0);

    // Enabling sharing immediately wakes the session and flushes the coalesced edits in 1 single POST!
    session.setSoloPrivate(false);
    await vi.advanceTimersByTimeAsync(50);
    expect(posts).toHaveLength(1);
    expect(typeof posts[0].updateB64).toBe("string");
    expect(posts[0].viewport).toEqual({ x: 240, y: 120, scale: 1.2, sheetId });

    session.close();
  });

  it("pauses rapid /collab pushes during active AI bursts and flushes coalesced delta on settle", async () => {
    vi.useFakeTimers();
    const deltaPosts: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        const parsed = JSON.parse(String(init.body)) as { updateB64?: string };
        if (parsed.updateB64) deltaPosts.push(parsed.updateB64);
        return Response.json({ seq: deltaPosts.length, peers: [] });
      }
      return Response.json({ revision: 1, latestSeq: 0, updates: [], peers: [] });
    }));

    const initial = getTemplate("blank-organic").create();
    const adapter = new LoroSyncAdapter(initial);
    const sheetId = initial.sheets[0].id;
    const topicId = initial.sheets[0].rootTopic.id;

    const session = new CollabSession(
      "team-user",
      crypto.randomUUID(),
      "Team",
      adapter,
      false,
      () => {},
      crypto.randomUUID(),
      0,
      1,
      () => {},
      false,
      initial,
    );
    session.start();
    await vi.advanceTimersByTimeAsync(50);

    session.setAiBurstActive(true);
    for (let i = 0; i < 15; i += 1) {
      adapter.applyCommand({ type: "topic/setTitle", sheetId, topicId, title: createRichText(`AI Step ${i}`) });
      await vi.advanceTimersByTimeAsync(300);
    }
    expect(deltaPosts).toHaveLength(0);

    // Settling AI burst flushes a single coalesced delta frame.
    session.setAiBurstActive(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(deltaPosts).toHaveLength(1);
    session.close();
  });

  it("tightens poll cadence to sub-second (<1s) with active peers/presenting and emits live sync meta & role downgrade events", async () => {
    vi.useFakeTimers();
    let getCalls = 0;
    let roleToReturn: "editor" | "viewer" = "editor";
    let reviewRev = 1;
    const remotePeer = () => ({
      peerId: "peer-alice",
      name: "Alice",
      email: "alice@example.test",
      color: "#10B981FF",
      selectedTopicIds: ["root"],
      viewport: { x: 120, y: 80, scale: 1.5, sheetId: "sheet-1" },
      presenting: true,
      updatedAt: Date.now(),
    });

    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        return Response.json({ seq: 0, peers: [remotePeer()] });
      }
      getCalls += 1;
      return Response.json({
        revision: 1,
        latestSeq: 0,
        updates: [],
        peers: [remotePeer()],
        meta: {
          myRole: roleToReturn,
          reviewRevision: reviewRev,
          latestReviewId: 7,
          openReviewCount: 2,
          unreadReviewCount: 1,
          latestDocRevision: 1,
          viewersCanComment: true,
        },
      });
    }));

    const initial = getTemplate("blank-organic").create();
    const adapter = new LoroSyncAdapter(initial);
    const metaEvents: CollabSyncMeta[] = [];
    const accessEvents: CollabAccessChangeEvent[] = [];

    const session = new CollabSession(
      "bob",
      crypto.randomUUID(),
      "Bob",
      adapter,
      false,
      () => {},
      crypto.randomUUID(),
      0,
      1,
      () => {},
      false,
      initial,
    );
    session.onSyncMeta((m) => metaEvents.push(m));
    session.onAccessChanged((e) => accessEvents.push(e));
    session.start();

    await vi.advanceTimersByTimeAsync(100);
    expect(getCalls).toBe(1);
    expect(metaEvents).toHaveLength(1);
    expect(metaEvents[0].unreadReviewCount).toBe(1);

    // Sub-second cadence (~850ms) when peer is active/presenting.
    roleToReturn = "viewer";
    reviewRev = 2;
    await vi.advanceTimersByTimeAsync(900);
    expect(getCalls).toBe(2);
    expect(metaEvents).toHaveLength(2);
    expect(metaEvents[1].myRole).toBe("viewer");
    expect(accessEvents).toEqual([
      { kind: "role_changed", previousRole: "editor", nextRole: "viewer" },
    ]);

    session.close();
  });

  it("emits revoked access event on mid-session 404/403 from GET /collab", async () => {
    vi.useFakeTimers();
    let allow = true;
    vi.stubGlobal("fetch", vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") return Response.json({ seq: 0, peers: [] });
      if (!allow) return Response.json({ error: "access denied" }, { status: 404 });
      return Response.json({
        revision: 1,
        latestSeq: 0,
        updates: [],
        peers: [],
        meta: {
          myRole: "editor",
          reviewRevision: 0,
          latestReviewId: 0,
          openReviewCount: 0,
          unreadReviewCount: 0,
          latestDocRevision: 1,
          viewersCanComment: false,
        },
      });
    }));

    const initial = getTemplate("blank-organic").create();
    const adapter = new LoroSyncAdapter(initial);
    const accessEvents: CollabAccessChangeEvent[] = [];
    const refresh = vi.fn();
    const session = new CollabSession("bob", crypto.randomUUID(), "Bob", adapter, false, () => {}, crypto.randomUUID(), 0, 1, refresh, false, initial);
    session.onAccessChanged((e) => accessEvents.push(e));
    session.start();

    await vi.advanceTimersByTimeAsync(100);
    allow = false;
    await vi.advanceTimersByTimeAsync(5_100);
    expect(accessEvents).toEqual([
      { kind: "revoked", previousRole: "editor", nextRole: null, status: 404 },
    ]);
    expect(refresh).toHaveBeenCalled();
    session.close();
  });
});

describe("Production Team Collaboration Worker APIs (D1 end-to-end)", () => {
  it("persists viewport, presenting, and authenticated email in /collab and returns live review & role sync meta", async () => {
    const alice = "collab-vp-alice";
    const bob = "collab-vp-bob";
    const aliceCookie = await signCookie(alice, "alice@team.test");
    const bobCookie = await signCookie(bob, "bob@team.test");
    const { mapId, sheetId, rootId } = await createMap(alice, aliceCookie, "Live Presence Map");

    // Share map with bob as editor
    await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role, email) VALUES (?, ?, 'editor', 'bob@team.test')")
      .bind(mapId, bob).run();

    // Alice posts presence with viewport + presenting: true
    const postRes = await api(`mindmaps/${mapId}/collab`, "POST", aliceCookie, {
      peerId: "alice-tab-1",
      name: "Alice",
      color: "#3B82F6FF",
      selectedTopicIds: [rootId],
      viewport: { x: 142.34, y: -55.78, scale: 1.255, sheetId },
      presenting: true,
    }, { [OWNER_HEADER]: alice });
    expect(postRes.status).toBe(200);
    const postBody = await postRes.json() as {
      peers: Array<{ peerId: string; email?: string; viewport?: { x: number; y: number; scale: number; sheetId?: string }; presenting?: boolean }>;
      meta?: { myRole: string };
    };
    expect(postBody.meta?.myRole).toBe("owner");
    expect(postBody.peers).toMatchObject([
      {
        peerId: "alice-tab-1",
        email: "alice@team.test",
        viewport: { x: 142.3, y: -55.8, scale: 1.255, sheetId },
        presenting: true,
      },
    ]);

    // Alice creates a comment thread mentioning Bob
    const commentRes = await api(`mindmaps/${mapId}/comments`, "POST", aliceCookie, {
      sheetId,
      topicId: rootId,
      body: "Hey @bob@team.test please review this node!",
    }, { [OWNER_HEADER]: alice });
    expect(commentRes.status).toBe(201);

    // Bob polls GET /collab -> receives Alice's viewport/presenting/email + live review counts + myRole
    const bobGet = await api(`mindmaps/${mapId}/collab?since=0`, "GET", bobCookie, undefined, { [OWNER_HEADER]: bob });
    expect(bobGet.status).toBe(200);
    const bobBody = await bobGet.json() as {
      peers: Array<{ peerId: string; email?: string; presenting?: boolean; viewport?: { scale: number } }>;
      meta: CollabSyncMeta;
    };
    expect(bobBody.peers[0]).toMatchObject({
      peerId: "alice-tab-1",
      email: "alice@team.test",
      presenting: true,
      viewport: { scale: 1.255 },
    });
    expect(bobBody.meta).toMatchObject({
      myRole: "editor",
      openReviewCount: 1,
      unreadReviewCount: 1,
      latestDocRevision: 1,
    });
    expect(bobBody.meta.reviewRevision).toBeGreaterThan(0);

    // Downgrade Bob to viewer -> next GET /collab reports myRole: 'viewer' immediately
    const downgrade = await api("shares/members", "PATCH", aliceCookie, {
      type: "mindmap",
      resourceId: mapId,
      subject: bob,
      role: "viewer",
    });
    expect(downgrade.status).toBe(200);
    const bobAfter = await (await api(`mindmaps/${mapId}/collab?since=0`, "GET", bobCookie, undefined, { [OWNER_HEADER]: bob })).json() as {
      meta: CollabSyncMeta;
    };
    expect(bobAfter.meta.myRole).toBe("viewer");

    // Verify viewer cannot submit CRDT delta
    const blockedEdit = await api(`mindmaps/${mapId}/collab`, "POST", bobCookie, {
      peerId: "bob-tab-1",
      name: "Bob",
      color: "#10B981FF",
      selectedTopicIds: [],
      updateB64: "AAAA",
    }, { [OWNER_HEADER]: bob });
    expect(blockedEdit.status).toBe(403);
  });

  it("signals swapped resolutions even when counts and the latest edit did not change", async () => {
    const owner = "resolution-swap";
    const cookie = await signCookie(owner);
    const headers = { [OWNER_HEADER]: owner };
    const { mapId, sheetId, rootId } = await createMap(owner, cookie, "Review revision");
    const other = await createMap(owner, cookie, "Separate map");
    const revision = (id: string) => env.DB.prepare("SELECT review_revision FROM mindmaps WHERE id = ?").bind(id).first("review_revision");
    const otherBefore = await revision(other.mapId);
    const path = `mindmaps/${mapId}`;
    const poll = async () => (await (await api(path + "/collab", "GET", cookie, undefined, headers)).json() as { meta: CollabSyncMeta }).meta;
    const create = async (body: string) => (await (await api(path + "/comments", "POST", cookie, { sheetId, topicId: rootId, body }, headers)).json() as { id: number }).id;
    const resolve = async (id: number, resolved: boolean) => {
      expect((await api(`${path}/comments/${id}`, "PATCH", cookie, { resolved }, headers)).status).toBe(200);
    };
    const first = await create("one");
    const second = await create("two");
    await resolve(first, true);
    const before = await poll();
    await resolve(first, false);
    await resolve(second, true);
    const after = await poll();
    expect(after).toEqual({ ...before, reviewRevision: expect.any(Number) });
    expect(after.reviewRevision).toBeGreaterThan(before.reviewRevision);
    expect(await poll()).toEqual(after);
    await env.DB.prepare("INSERT INTO mindmap_review_replies (thread_id, body, author) VALUES (?, 'body', 'test')").bind(first).run();
    const reply = await poll();
    await env.DB.prepare("UPDATE mindmap_review_replies SET body = 'edited' WHERE thread_id = ?").bind(first).run();
    const edited = await poll();
    expect(edited.reviewRevision).toBeGreaterThan(reply.reviewRevision);
    await env.DB.prepare("DELETE FROM mindmap_review_replies WHERE thread_id = ?").bind(first).run();
    const removed = await poll();
    expect(removed.reviewRevision).toBeGreaterThan(edited.reviewRevision);
    expect((await api(path + "/comments/read", "POST", cookie, undefined, headers)).status).toBe(200);
    expect((await poll()).reviewRevision).toBe(removed.reviewRevision);
    await expect(env.DB.batch([
      env.DB.prepare("DELETE FROM mindmap_review_threads WHERE id = ?").bind(first),
      env.DB.prepare("UPDATE mindmaps SET revision = 0 WHERE id = ?").bind(mapId),
    ])).rejects.toThrow(/constraint/i);
    expect(await revision(mapId)).toBe(removed.reviewRevision);
    await env.DB.prepare("DELETE FROM mindmap_review_threads WHERE id = ?").bind(first).run();
    expect((await poll()).reviewRevision).toBeGreaterThan(removed.reviewRevision);
    expect(await revision(other.mapId)).toBe(otherBefore);
  });

  it.each(["mention", "thread", "reply"])("prioritizes an older unread %s before limiting the mixed inbox", async source => {
    const reader = `inbox-order-${source}`;
    const email = `${reader}@example.test`;
    const cookie = await signCookie(reader);
    const older = await createMap(reader, cookie, "Earlier");
    const newer = await createMap(reader, cookie, "Later");
    const author = "peer@example.test";
    const body = source === "mention" ? `Review @${email}` : "Review";
    for (const [map, createdAt] of [[older, "2026-01-01T00:00:00Z"], [newer, "2026-02-01T00:00:00Z"]] as const) {
      const threadId = await env.DB.prepare(`
        INSERT INTO mindmap_review_threads (mindmap_id, sheet_id, topic_id, topic_title, body, author, created_at)
        VALUES (?, ?, ?, 'Root', ?, ?, ?) RETURNING id
      `).bind(map.mapId, map.sheetId, map.rootId, body, source === "reply" ? email : author, createdAt).first<number>("id");
      if (source === "mention") {
        await env.DB.prepare(`
          INSERT INTO mindmap_review_mentions (mentioned_email, source_type, source_id, mindmap_id, thread_id, created_at)
          VALUES (?, 'thread', ?, ?, ?, ?)
        `).bind(email, threadId, map.mapId, threadId, createdAt).run();
      } else if (source === "reply") {
        await env.DB.prepare("INSERT INTO mindmap_review_replies (thread_id, body, author, created_at) VALUES (?, 'Reply', ?, ?)")
          .bind(threadId, author, createdAt).run();
      }
    }
    const read = async (mapId: string) => {
      expect((await api("notifications/read", "POST", cookie, { mapId })).status).toBe(200);
    };
    const list = async (query: string) => {
      const response = await api(`notifications?${query}`, "GET", cookie);
      expect(response.status).toBe(200);
      return response.json();
    };
    await read(newer.mapId);
    const unseen = { mapId: older.mapId, kind: source === "mention" ? "mention" : "review", read: false };
    const seen = { mapId: newer.mapId, read: true };
    expect(await list("limit=1&unreadOnly=1")).toMatchObject({ unreadCount: 1, items: [unseen] });
    expect(await list("limit=2")).toMatchObject({ unreadCount: 1, items: [unseen, seen] });
    expect(await list("limit=1")).toMatchObject({ unreadCount: 1, items: [unseen] });
    await read(older.mapId);
    expect(await list("limit=1")).toMatchObject({ unreadCount: 0, items: [seen] });
  });

  it("keeps unread invitations ahead of read comments on inbox pages larger than 50", async () => {
    const reader = "inbox-invite-window";
    const cookie = await signCookie(reader);
    const { mapId, sheetId, rootId } = await createMap(reader, cookie, "Read discussion");
    await env.DB.prepare(`
      INSERT INTO mindmap_review_threads (mindmap_id, sheet_id, topic_id, topic_title, body, author, created_at)
      VALUES (?, ?, ?, 'Root', 'Seen', 'peer@example.test', '2026-01-01T00:00:00Z')
    `).bind(mapId, sheetId, rootId).run();
    expect((await api("notifications/read", "POST", cookie, { mapId })).status).toBe(200);
    await env.DB.batch(Array.from({ length: 51 }, () =>
      env.DB.prepare("INSERT INTO workspaces (id, owner, name) VALUES (?, 'invite-window-host', 'Team')").bind(crypto.randomUUID()),
    ));
    await env.DB.prepare(`
      INSERT INTO direct_invites (id, type, resource_id, role, inviter_subject, inviter_email, invitee_email, expires_at)
      SELECT id, 'workspace', id, 'viewer', owner, 'host@example.test', ?, ? FROM workspaces WHERE owner = 'invite-window-host'
    `).bind(`${reader}@example.test`, Date.now() + 60_000).run();
    const response = await api("notifications?limit=51", "GET", cookie);
    expect(response.status).toBe(200);
    const page = await response.json() as { items: Array<{ kind: string; read: boolean }> };
    expect(page).toMatchObject({ unreadCount: 51, pendingInvites: 51 });
    expect(page.items).toHaveLength(51);
    expect(page.items.filter(item => item.kind === "invite" && !item.read)).toHaveLength(51);
  });

  it("supports comment edit/delete lifecycle with atomic mention updates and /api/notifications inbox + mark read", async () => {
    const alice = "rev-alice";
    const bob = "rev-bob";
    const carol = "rev-carol";
    const aliceCookie = await signCookie(alice, "alice@rev.test");
    const bobCookie = await signCookie(bob, "bob@rev.test");
    const carolCookie = await signCookie(carol, "carol@rev.test");
    const { mapId, sheetId, rootId } = await createMap(alice, aliceCookie, "Review Lifecycle Map");

    await env.DB.batch([
      env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role, email) VALUES (?, ?, 'editor', 'bob@rev.test')").bind(mapId, bob),
      env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role, email) VALUES (?, ?, 'viewer', 'carol@rev.test')").bind(mapId, carol),
    ]);

    // Also send Carol a pending direct invite to another map so inbox combines mentions + reviews + invites.
    const secondMap = await createMap(alice, aliceCookie, "Second Invite Map");
    expect((await api("shares/direct", "POST", aliceCookie, {
      type: "mindmap",
      resourceId: secondMap.mapId,
      email: "carol@rev.test",
      role: "editor",
    })).status).toBe(201);

    // Alice creates thread mentioning Bob
    const created = await (await api(`mindmaps/${mapId}/comments`, "POST", aliceCookie, {
      sheetId,
      topicId: rootId,
      body: "Initial check @bob@rev.test",
    }, { [OWNER_HEADER]: alice })).json() as { id: number };

    // Bob checks notifications inbox -> sees unread @mention
    const bobInbox1 = await (await api("notifications", "GET", bobCookie)).json() as {
      items: Array<{ kind: string; mapId?: string; threadId?: number; topicId?: string; read: boolean }>;
      unreadCount: number;
      unreadMentions: number;
    };
    expect(bobInbox1.unreadMentions).toBe(1);
    expect(bobInbox1.items[0]).toMatchObject({
      kind: "mention",
      mapId,
      threadId: created.id,
      topicId: rootId,
      read: false,
    });

    // Bob cannot edit Alice's thread (403)
    expect((await api(`mindmaps/${mapId}/comments/${created.id}`, "PATCH", bobCookie, {
      body: "Hijacked",
    }, { [OWNER_HEADER]: bob })).status).toBe(403);

    // Atomic validation regression: viewer with viewersCanComment who owns a thread sending { body, resolved: true }
    // or owner sending { body, resolved: "invalid" } must NOT partially persist the body mutation!
    expect((await api(`mindmaps/${mapId}/comments`, "PATCH", aliceCookie, { viewersCanComment: true }, { [OWNER_HEADER]: alice })).status).toBe(200);
    const carolThread = await (await api(`mindmaps/${mapId}/comments`, "POST", carolCookie, {
      sheetId,
      topicId: rootId,
      body: "Carol original body",
    }, { [OWNER_HEADER]: carol })).json() as { id: number };
    expect((await api(`mindmaps/${mapId}/comments/${carolThread.id}`, "PATCH", carolCookie, {
      body: "Should NOT persist on 403",
      resolved: true,
    }, { [OWNER_HEADER]: carol })).status).toBe(403);
    expect((await api(`mindmaps/${mapId}/comments/${created.id}`, "PATCH", aliceCookie, {
      body: "Should NOT persist on 400",
      resolved: "not-a-boolean",
    }, { [OWNER_HEADER]: alice })).status).toBe(400);
    const carolDetail = await (await api(`mindmaps/${mapId}/comments/${carolThread.id}`, "GET", carolCookie, undefined, { [OWNER_HEADER]: carol })).json() as {
      thread: { body: string };
    };
    expect(carolDetail.thread.body).toBe("Carol original body");
    const aliceDetail = await (await api(`mindmaps/${mapId}/comments/${created.id}`, "GET", aliceCookie, undefined, { [OWNER_HEADER]: alice })).json() as {
      thread: { body: string };
    };
    expect(aliceDetail.thread.body).toBe("Initial check @bob@rev.test");
    // Clean up Carol's extra thread before checking notification counts below
    expect((await api(`mindmaps/${mapId}/comments/${carolThread.id}`, "DELETE", carolCookie, undefined, { [OWNER_HEADER]: carol })).status).toBe(200);

    // Alice edits her thread to mention Carol instead of Bob -> mentions table updated atomically!
    const edited = await api(`mindmaps/${mapId}/comments/${created.id}`, "PATCH", aliceCookie, {
      body: "Updated check @carol@rev.test",
    }, { [OWNER_HEADER]: alice });
    expect(edited.status).toBe(200);
    const editedJson = await edited.json() as { editedAt: string; mentions: string[] };
    expect(editedJson.editedAt).toBeTruthy();
    expect(editedJson.mentions).toEqual(["carol@rev.test"]);

    // Carol checks notifications inbox -> sees mention + pending invite!
    const carolInbox = await (await api("notifications", "GET", carolCookie)).json() as {
      items: Array<{ kind: string; mapId?: string; read: boolean }>;
      unreadMentions: number;
      pendingInvites: number;
      unreadCount: number;
    };
    expect(carolInbox.unreadMentions).toBe(1);
    expect(carolInbox.pendingInvites).toBe(1);
    expect(carolInbox.unreadCount).toBe(2);

    // Bob replies to thread, then edits and deletes his own reply
    const reply = await (await api(`mindmaps/${mapId}/comments/${created.id}`, "POST", bobCookie, {
      body: "Looks good @carol@rev.test",
    }, { [OWNER_HEADER]: bob })).json() as { id: number };
    expect((await api(`mindmaps/${mapId}/comments/${created.id}/replies/${reply.id}`, "PATCH", bobCookie, {
      body: "Revised reply",
    }, { [OWNER_HEADER]: bob })).status).toBe(200);
    // Carol (viewer, not author) cannot delete Bob's reply
    expect((await api(`mindmaps/${mapId}/comments/${created.id}/replies/${reply.id}`, "DELETE", carolCookie, undefined, { [OWNER_HEADER]: carol })).status).toBe(403);
    // Bob deletes his own reply -> mention cleaned up
    expect((await api(`mindmaps/${mapId}/comments/${created.id}/replies/${reply.id}`, "DELETE", bobCookie, undefined, { [OWNER_HEADER]: bob })).status).toBe(200);

    // Mark Carol's notifications read for the map -> unreadMentions becomes 0, pendingInvite remains 1
    expect((await api("notifications/read", "POST", carolCookie, { mapId })).status).toBe(200);
    const carolInboxAfter = await (await api("notifications", "GET", carolCookie)).json() as {
      unreadMentions: number;
      pendingInvites: number;
      unreadCount: number;
    };
    expect(carolInboxAfter.unreadMentions).toBe(0);
    expect(carolInboxAfter.pendingInvites).toBe(1);

    // Test sinceId filtering on GET /comments
    const sinceEmpty = await (await api(`mindmaps/${mapId}/comments?sinceId=${created.id}`, "GET", aliceCookie, undefined, { [OWNER_HEADER]: alice })).json() as {
      threads: unknown[];
    };
    expect(sinceEmpty.threads).toHaveLength(0);

    // Alice deletes the thread -> thread & mentions completely removed
    expect((await api(`mindmaps/${mapId}/comments/${created.id}`, "DELETE", aliceCookie, undefined, { [OWNER_HEADER]: alice })).status).toBe(200);
    const mentionCount = await env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_review_mentions WHERE thread_id = ?")
      .bind(created.id).first<number>("count");
    expect(mentionCount).toBe(0);
  });

  it("marks all conversations read across maps without consuming invitations, including on repeat", async () => {
    const author = "inbox-author";
    const reader = "inbox-reader";
    const email = `${reader}@example.test`;
    const authorCookie = await signCookie(author);
    const readerCookie = await signCookie(reader);
    for (const body of [`Please check @${email}`, "Second discussion"]) {
      const { mapId, sheetId, rootId } = await createMap(author, authorCookie, body);
      await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role, email) VALUES (?, ?, 'viewer', ?)")
        .bind(mapId, reader, email).run();
      expect((await api(`mindmaps/${mapId}/comments`, "POST", authorCookie, {
        sheetId, topicId: rootId, body,
      }, { [OWNER_HEADER]: author })).status).toBe(201);
    }
    const pending = await createMap(author, authorCookie, "Awaiting a decision");
    expect((await api("shares/direct", "POST", authorCookie, {
      type: "mindmap", resourceId: pending.mapId, email, role: "viewer",
    })).status).toBe(201);
    const unread = async () => (await api("notifications?unreadOnly=1", "GET", readerCookie)).json();
    expect(await unread()).toMatchObject({ unreadMentions: 1, unreadReviews: 1, pendingInvites: 1, unreadCount: 3 });

    const markAll = async () => {
      const response = await api("notifications/read", "POST", readerCookie, { all: true });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ read: true, updatedMaps: 2 });
      expect(await unread()).toMatchObject({
        unreadMentions: 0, unreadReviews: 0, pendingInvites: 1, unreadCount: 1,
        items: [{ kind: "invite", resourceId: pending.mapId, read: false }],
      });
    };
    await markAll();
    await markAll();
  });

  it("exposes Collaborator Directory to all authorized members (including viewers) while blocking outsiders", async () => {
    const owner = "dir-owner";
    const editor = "dir-editor";
    const viewer = "dir-viewer";
    const outsider = "dir-outsider";
    const ownerCookie = await signCookie(owner, "owner@dir.test");
    const editorCookie = await signCookie(editor, "editor@dir.test");
    const viewerCookie = await signCookie(viewer, "viewer@dir.test");
    const outsiderCookie = await signCookie(outsider, "outsider@dir.test");

    const ws = await (await api("workspaces", "POST", ownerCookie, { name: "Dir Team" })).json() as { id: string };
    await env.DB.batch([
      env.DB.prepare("INSERT INTO workspace_members (workspace_id, subject, role, email) VALUES (?, ?, 'editor', 'editor@dir.test')").bind(ws.id, editor),
      env.DB.prepare("INSERT INTO workspace_members (workspace_id, subject, role, email) VALUES (?, ?, 'viewer', 'viewer@dir.test')").bind(ws.id, viewer),
    ]);
    const { mapId } = await createMap(owner, ownerCookie, "Team Map", ws.id);

    // Viewer can read both workspace and mindmap collaborator directories (for @mention autocomplete)
    const wsDirRes = await api(`workspaces/${ws.id}/members`, "GET", viewerCookie);
    expect(wsDirRes.status).toBe(200);
    const wsDir = await wsDirRes.json() as Array<{ subject: string; email: string | null; role: string; isOwner: boolean }>;
    expect(wsDir.map((m) => ({ subject: m.subject, role: m.role, isOwner: m.isOwner }))).toEqual([
      { subject: owner, role: "owner", isOwner: true },
      { subject: editor, role: "editor", isOwner: false },
      { subject: viewer, role: "viewer", isOwner: false },
    ]);

    const mapDirRes = await api(`mindmaps/${mapId}/members`, "GET", editorCookie);
    expect(mapDirRes.status).toBe(200);
    const mapDir = await mapDirRes.json() as Array<{ subject: string; email: string | null; role: string }>;
    expect(mapDir.some((m) => m.email === "editor@dir.test")).toBe(true);
    expect(mapDir.some((m) => m.email === "viewer@dir.test")).toBe(true);

    // Outsider gets 404 (no member leakage!)
    expect((await api(`workspaces/${ws.id}/members`, "GET", outsiderCookie)).status).toBe(404);
    expect((await api(`mindmaps/${mapId}/members`, "GET", outsiderCookie)).status).toBe(404);
  });

  it("supports workspace ownership transfer, map duplication, editor viewer-only invites, and activity feed", async () => {
    const owner = "gov-owner";
    const editor = "gov-editor";
    const viewer = "gov-viewer";
    const outsider = "gov-outsider";
    const ownerCookie = await signCookie(owner, "owner@gov.test");
    const editorCookie = await signCookie(editor, "editor@gov.test");
    const viewerCookie = await signCookie(viewer, "viewer@gov.test");
    const outsiderCookie = await signCookie(outsider, "outsider@gov.test");

    const ws = await (await api("workspaces", "POST", ownerCookie, { name: "Governance Hub" })).json() as { id: string };
    await env.DB.batch([
      env.DB.prepare("INSERT INTO workspace_members (workspace_id, subject, role, email) VALUES (?, ?, 'editor', 'editor@gov.test')").bind(ws.id, editor),
      env.DB.prepare("INSERT INTO workspace_members (workspace_id, subject, role, email) VALUES (?, ?, 'viewer', 'viewer@gov.test')").bind(ws.id, viewer),
    ]);
    const { mapId } = await createMap(owner, ownerCookie, "Source Blueprint", ws.id);

    // Workspace editor CAN invite a viewer, CANNOT invite an editor (zero privilege escalation!)
    const editorInviteEditor = await api("shares/direct", "POST", editorCookie, {
      type: "workspace",
      resourceId: ws.id,
      email: "newperson@gov.test",
      role: "editor",
    });
    expect(editorInviteEditor.status).toBe(403);

    const editorInviteViewer = await api("shares/direct", "POST", editorCookie, {
      type: "workspace",
      resourceId: ws.id,
      email: "guest@gov.test",
      role: "viewer",
    });
    expect(editorInviteViewer.status).toBe(201);

    // Viewer can duplicate the map into their own personal workspace, NOT into the team workspace
    const dupDenied = await api(`mindmaps/${mapId}/duplicate`, "POST", viewerCookie, {
      workspaceId: ws.id,
      title: "Unauthorized Copy",
    }, { [OWNER_HEADER]: viewer });
    expect(dupDenied.status).toBe(403);

    const dupPersonal = await api(`mindmaps/${mapId}/duplicate`, "POST", viewerCookie, {
      workspaceId: null,
      title: "Viewer Personal Copy",
    }, { [OWNER_HEADER]: viewer });
    expect(dupPersonal.status).toBe(201);
    const copied = await dupPersonal.json() as { id: string; title: string; workspaceId: string | null; revision: number };
    expect(copied.title).toBe("Viewer Personal Copy");
    expect(copied.workspaceId).toBeNull();
    expect(copied.revision).toBe(1);

    // Verify copied map is readable and has saved_by_email populated
    const revRow = await env.DB.prepare("SELECT saved_by_email AS email FROM mindmap_revisions WHERE mindmap_id = ? AND revision = 1")
      .bind(copied.id).first<{ email: string | null }>();
    expect(revRow?.email).toBe("viewer@gov.test");

    // Non-owner cannot transfer workspace ownership
    expect((await api(`workspaces/${ws.id}/transfer-ownership`, "POST", editorCookie, { newOwnerSubject: viewer })).status).toBe(403);
    // Cannot transfer to non-member
    expect((await api(`workspaces/${ws.id}/transfer-ownership`, "POST", ownerCookie, { newOwnerSubject: outsider })).status).toBe(404);

    // Owner transfers ownership to editor -> editor becomes owner, previous owner becomes editor
    const transfer = await api(`workspaces/${ws.id}/transfer-ownership`, "POST", ownerCookie, { newOwnerSubject: editor });
    expect(transfer.status).toBe(200);
    expect(await transfer.json()).toEqual({
      transferred: true,
      workspaceId: ws.id,
      newOwnerSubject: editor,
      newOwnerEmail: "editor@gov.test",
    });

    const newMembers = await (await api(`workspaces/${ws.id}/members`, "GET", editorCookie)).json() as Array<{ subject: string; role: string; isOwner: boolean }>;
    expect(newMembers.find((m) => m.subject === editor)).toMatchObject({ role: "owner", isOwner: true });
    expect(newMembers.find((m) => m.subject === owner)).toMatchObject({ role: "editor", isOwner: false });

    // Workspace activity log records creation, invite, and ownership transfer; outsider blocked with 404
    const actRes = await api(`workspaces/${ws.id}/activity`, "GET", editorCookie);
    expect(actRes.status).toBe(200);
    const acts = await actRes.json() as Array<{ action: string; actorEmail: string | null }>;
    expect(acts.map((a) => a.action)).toEqual(expect.arrayContaining(["workspace_created", "member_invited", "ownership_transferred"]));
    expect((await api(`workspaces/${ws.id}/activity`, "GET", outsiderCookie)).status).toBe(404);
  });

  it("validates pinnedRevision existence in public-links and enforces If-Match + active editor conflict safety in Agent API", async () => {
    const owner = "hardening-owner";
    const ownerCookie = await signCookie(owner, "owner@hard.test");
    const { mapId, rootId } = await createMap(owner, ownerCookie, "Hardened Map");

    // 1. Public link rejects pinning a non-existent revision (999) with 404
    const badPin = await api(`mindmaps/${mapId}/public-link`, "PUT", ownerCookie, { pinnedRevision: 999 });
    expect(badPin.status).toBe(404);

    // Pinning existing revision 1 succeeds
    const goodPin = await api(`mindmaps/${mapId}/public-link`, "PUT", ownerCookie, { pinnedRevision: 1 });
    expect(goodPin.status).toBe(200);

    // 2. Agent API: create personal API token
    const tokRes = await api("tokens", "POST", ownerCookie, { name: "Test Agent", scope: "maps:write" });
    expect(tokRes.status).toBe(201);
    const { token } = await tokRes.json() as { token: string };
    const authHeader = { Authorization: `Bearer ${token}` };

    // If-Match mismatch returns 412 with currentRevision
    const mismatch = await api(`v1/maps/${mapId}/commands`, "POST", "", {
      ops: [{ kind: "setTitle", targetTopicId: rootId, title: "Should fail" }],
    }, { ...authHeader, "If-Match": '"5"' });
    expect(mismatch.status).toBe(412);
    expect(await mismatch.json()).toMatchObject({ code: "revision_mismatch", expectedRevision: 5, currentRevision: 1 });

    // Active live human editor in room triggers 409 active_live_editors conflict unless force: true
    expect((await api(`mindmaps/${mapId}/collab`, "POST", ownerCookie, {
      peerId: "live-human",
      name: "Owner Live",
      color: "#3B82F6FF",
      selectedTopicIds: [rootId],
    }, { [OWNER_HEADER]: owner })).status).toBe(200);

    const liveConflict = await api(`v1/maps/${mapId}/commands`, "POST", "", {
      ops: [{ kind: "setTitle", targetTopicId: rootId, title: "Blocked by active editor" }],
    }, { ...authHeader, "If-Match": '"1"' });
    expect(liveConflict.status).toBe(409);
    expect(await liveConflict.json()).toMatchObject({
      code: "active_live_editors",
      currentRevision: 1,
      activeEditors: [expect.objectContaining({ peerId: "live-human", name: "Owner Live" })],
    });

    // With force: true and matching If-Match, Agent write succeeds and records agent email on revision & activity log
    const forced = await api(`v1/maps/${mapId}/commands`, "POST", "", {
      force: true,
      ops: [{ kind: "setTitle", targetTopicId: rootId, title: "Updated by Agent" }],
    }, { ...authHeader, "If-Match": '"1"' });
    expect(forced.status).toBe(200);

    const revEmail = await env.DB.prepare("SELECT saved_by_email AS email FROM mindmap_revisions WHERE mindmap_id = ? AND revision = 2")
      .bind(mapId).first<{ email: string | null }>();
    expect(revEmail?.email).toBe("owner@hard.test (Agent)");

    const mapActs = await (await api(`mindmaps/${mapId}/activity`, "GET", ownerCookie)).json() as Array<{ action: string; actorEmail: string | null }>;
    expect(mapActs).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: "agent_commands_applied", actorEmail: "owner@hard.test (Agent)" }),
    ]));
  });

  it("throttles CRDT frame pruning scan while still enforcing retention bounds on every 10th frame", async () => {
    const owner = "prune-owner";
    const ownerCookie = await signCookie(owner, "prune@test.test");
    const { mapId } = await createMap(owner, ownerCookie, "Prune Test Map");

    // Seed 205 historical CRDT rows directly, then post updates until seq % 10 === 0 triggers pruning
    const inserts: D1PreparedStatement[] = [];
    for (let i = 0; i < 205; i += 1) {
      inserts.push(
        env.DB.prepare(
          "INSERT INTO mindmap_crdt_updates (mindmap_id, peer_id, actor, update_b64, byte_size) VALUES (?, 'seed', ?, 'AAAA', 4)",
        ).bind(mapId, owner),
      );
    }
    await env.DB.batch(inserts);

    let lastSeq = 0;
    for (let step = 0; step < 10; step += 1) {
      const res = await api(`mindmaps/${mapId}/collab`, "POST", ownerCookie, {
        peerId: "writer-1",
        name: "Owner",
        color: "#3B82F6FF",
        selectedTopicIds: [],
        updateB64: "AAAA",
      }, { [OWNER_HEADER]: owner });
      expect(res.status).toBe(200);
      const data = await res.json() as { seq: number };
      lastSeq = data.seq;
      if (lastSeq % 10 === 0) break;
    }
    expect(lastSeq % 10).toBe(0);

    const remaining = await env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_crdt_updates WHERE mindmap_id = ?")
      .bind(mapId).first<number>("count");
    expect(remaining).toBeLessThanOrEqual(200);
  });
});
