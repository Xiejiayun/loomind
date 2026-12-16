import { applyMigrations } from "./fixtures/migrations.js";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { createSheet, createTopic, getTemplate, type MindmapDocument } from "@mindmap/core";
import worker from "../worker/auth.js";
import { handleAi, resolveWebSearchDecision } from "../worker/ai.js";
import {
  buildUserPrompt,
  IncrementalJsonStreamScanner,
  type GroundedAiRequest,
  type WorkerAiRequest,
} from "../worker/ai-providers.js";
import { clearSearchCache, isPublicWebUrl, searchWithProGateway } from "../worker/ai-search.js";
import { isolateSourceTaskRequest } from "../worker/ai-source-task.js";
import { pruneOrphanContentBlobs } from "../worker/content-storage.js";
import { packDocument, unpackDocument } from "../worker/document-storage.js";
import { runMaintenance } from "../worker/maintenance.js";
import { OWNER_HEADER } from "../src/drafts/shared.js";

const origin = "https://loomind-audit.test";
const client = "audit-test.apps.googleusercontent.com";
const tokenKey = await generateKeyPair("RS256");
const publicKey = { ...(await exportJWK(tokenKey.publicKey)), alg: "RS256", kid: "audit-fixture" };

let platform: PlatformProxy<Env>;
let env: Env;
const realFetch = globalThis.fetch;

async function req(
  path: string,
  method = "GET",
  cookie = "",
  body?: unknown,
  headers?: Record<string, string>,
  customEnv = env,
) {
  return worker.fetch(
    new Request(`${origin}/api/${path}`, {
      method,
      headers: {
        Origin: origin,
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    customEnv,
  );
}

async function login(sub: string): Promise<string> {
  const ch = await req("auth/challenge", "POST");
  expect(ch.status).toBe(200);
  const { nonce } = (await ch.json()) as { nonce: string };
  const chCookie = ch.headers.getSetCookie()[0].split(";")[0];
  const now = Math.floor(Date.now() / 1000);
  const credential = await new SignJWT({
    nonce,
    sub,
    email: `${sub}@example.test`,
    email_verified: true,
    aud: client,
    iss: "https://accounts.google.com",
    iat: now,
    exp: now + 300,
  })
    .setProtectedHeader({ alg: "RS256", kid: "audit-fixture" })
    .sign(tokenKey.privateKey);
  const res = await req("auth/google", "POST", chCookie, {
    credential,
    turnstileToken: crypto.randomUUID(),
  });
  expect(res.status).toBe(200);
  return res.headers.getSetCookie()[0].split(";")[0];
}

function makeLargeRasterBase64(seedByte = 0x5a, rawBytes = 6_000): string {
  const bytes = new Uint8Array(rawBytes);
  for (let i = 0; i < rawBytes; i++) {
    bytes[i] = (seedByte + i * 17) & 0xff;
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function installDefaultAuthFetch() {
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url === "https://www.googleapis.com/oauth2/v3/certs") {
      return Response.json({ keys: [publicKey] });
    }
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, hostname: "loomind-audit.test", action: "google_login" });
    }
    const host = new URL(url).hostname;
    if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") {
      return realFetch(input, init);
    }
    throw new Error(`Unexpected outbound fetch: ${url}`);
  });
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler-r2.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  await applyMigrations(platform.env.DB);
  env = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    GOOGLE_CLIENT_ID: client,
    TURNSTILE_SITE_KEY: "test-site",
    TURNSTILE_SECRET: "test-secret",
    SESSION_SECRET: "test-only-audit-session-secret-32-bytes-minimum",
    AI_ALLOW_MOCK: "true",
    AI_PRO_DAILY_LIMIT: "20",
  };
  installDefaultAuthFetch();
}, 30_000);

afterEach(() => {
  clearSearchCache();
  vi.useRealTimers();
  installDefaultAuthFetch();
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await platform?.dispose();
});

describe("Audit Worker Fixes — P0/P1/P2 Regression Suite", () => {
  it("P0/P1: workspace templates preserve externalized raster asset blob refs even after source map purge + orphan GC, and clean up template refs on delete", async () => {
    const owner = "tpl-asset-owner";
    const cookie = await login(owner);

    const wsRes = await req("workspaces", "POST", cookie, { name: "Template Assets Team" });
    expect(wsRes.status).toBe(201);
    const { id: wsId } = (await wsRes.json()) as { id: string };

    const sourceMapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    const assetId = "hero-raster-1";
    const dataBase64 = makeLargeRasterBase64(0x33, 6_400);
    doc.assets = {
      [assetId]: {
        resourceId: assetId,
        mimeType: "image/png",
        sha256: "a".repeat(64),
        dataBase64,
        width: 320,
        height: 200,
      },
    };
    doc.sheets[0].rootTopic.image = { resourceId: assetId, width: 320, height: 200, pos: "top" };

    // Save source map into workspace via X-Loomind-Workspace header (even with CONTENT_BUCKET bound, >=4 KiB raster assets must externalize!)
    const putRes = await req(
      `mindmaps/${sourceMapId}`,
      "PUT",
      cookie,
      doc,
      { [OWNER_HEADER]: owner, "If-Match": '"0"', "X-Loomind-Workspace": wsId },
    );
    expect(putRes.status).toBe(200);

    const sourceAssetRefs = await env.DB.prepare(
      "SELECT ref_key AS refKey, sha256 FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'mindmap' AND ref_key LIKE 'asset:%'",
    )
      .bind(sourceMapId)
      .all<{ refKey: string; sha256: string }>();
    expect(sourceAssetRefs.results).toHaveLength(1);
    const assetSha = sourceAssetRefs.results[0].sha256;
    expect(assetSha).toMatch(/^[0-9a-f]{64}$/);
    expect(sourceAssetRefs.results[0].refKey).toBe(`asset:${assetSha}`);

    // Publish workspace template from source map
    const pubTplRes = await req(`workspaces/${wsId}/templates`, "POST", cookie, { mindmapId: sourceMapId });
    expect(pubTplRes.status).toBe(201);
    const { id: tplId } = (await pubTplRes.json()) as { id: string };

    const tplRefs = await env.DB.prepare(
      "SELECT ref_key AS refKey FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'template' ORDER BY ref_key",
    )
      .bind(tplId)
      .all<{ refKey: string }>();
    expect(tplRefs.results.map((r) => r.refKey)).toEqual([`asset:${assetSha}`, "head"]);

    // Hard-delete source map directly (`DELETE /api/mindmaps/:id` without `?trash=true` calls `purgeOwnedMaps`), then run orphan blob GC with minAgeMs: 0
    const delMap = await req(`mindmaps/${sourceMapId}`, "DELETE", cookie, undefined, { [OWNER_HEADER]: owner });
    expect(delMap.status).toBe(200);
    await pruneOrphanContentBlobs(env, env.DB, { minAgeMs: 0, limit: 200 });

    // Create a copy from the template: must succeed (201) and hydrate the full PNG dataBase64 on GET (not 503!)
    const copyRes = await req(`workspaces/${wsId}/templates/${tplId}/copies`, "POST", cookie, {});
    expect(copyRes.status).toBe(201);
    const { id: copiedMapId } = (await copyRes.json()) as { id: string };

    const getCopy = await req(`mindmaps/${copiedMapId}`, "GET", cookie, undefined, { [OWNER_HEADER]: owner });
    expect(getCopy.status).toBe(200);
    const copiedPayload = (await getCopy.json()) as { revision: number; document: MindmapDocument };
    expect(copiedPayload.document.assets[assetId]?.dataBase64).toBe(dataBase64);

    // Revision 1 of copied map also holds its `1:asset:...` ref
    const rev1Res = await req(`mindmaps/${copiedMapId}/revisions/1`, "GET", cookie, undefined, {
      [OWNER_HEADER]: owner,
    });
    expect(rev1Res.status).toBe(200);
    const rev1Body = (await rev1Res.json()) as { document: MindmapDocument };
    expect(rev1Body.document.assets[assetId]?.dataBase64).toBe(dataBase64);

    // Deleting the template removes all `template` refs (`head` and `asset:%`)
    const delTpl = await req(`workspaces/${wsId}/templates/${tplId}`, "DELETE", cookie);
    expect(delTpl.status).toBe(200);
    const remainingTplRefs = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'template'",
    )
      .bind(tplId)
      .first<number>("cnt");
    expect(remainingTplRefs).toBe(0);
  });

  it("P1: public-links R2 fast-read path hydrates externalized asset-blob pointers instead of leaking raw pointers", async () => {
    const owner = "pub-r2-asset-owner";
    const cookie = await login(owner);
    const mapId = crypto.randomUUID();

    const doc = getTemplate("blank-organic").create();
    const assetId = "pub-diagram";
    const dataBase64 = makeLargeRasterBase64(0x77, 5_500);
    doc.assets = {
      [assetId]: {
        resourceId: assetId,
        mimeType: "image/png",
        sha256: "b".repeat(64),
        dataBase64,
        width: 400,
        height: 250,
      },
    };
    doc.sheets[0].rootTopic.image = { resourceId: assetId, width: 400, height: 250, pos: "top" };

    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(
      200,
    );

    const shareRes = await req(
      `mindmaps/${mapId}/public-link`,
      "PUT",
      cookie,
      { hideNotes: false },
      { [OWNER_HEADER]: owner },
    );
    expect(shareRes.status).toBe(200);
    const { token: publicToken } = (await shareRes.json()) as { token: string };
    expect(publicToken).toBeTruthy();

    // Verify KV holds `contentKey` so `readPublicMap` takes the KV + R2 fast path
    const kvRaw = await env.PUBLIC_LINKS_KV!.get(`pub:${mapId}`);
    expect(kvRaw).toBeTruthy();
    expect(JSON.parse(kvRaw!).contentKey).toMatch(/^blobs\//);

    const pubRes = await worker.fetch(
      new Request(`${origin}/api/public-maps/${mapId}`, {
        headers: { Authorization: `Bearer ${publicToken}` },
      }),
      env,
    );
    expect(pubRes.status).toBe(200);
    const pubPayload = (await pubRes.json()) as { revision: number; document: MindmapDocument };
    expect(pubPayload.document.assets[assetId]?.dataBase64).toBe(dataBase64);
    expect(pubPayload.document.assets[assetId]?.dataBase64.startsWith("asset-blob:")).toBe(false);
  });

  it("P0: Agent API preserves externalized assets, supports all 11 AiSafeCommand kinds, enforces 24-op & 10-item caps, supports sheetId, and returns review replies; maintenance migrates legacy maps with asset deduplication", async () => {
    const owner = "agent-parity-owner";
    const cookie = await login(owner);

    const patRes = await req("tokens", "POST", cookie, { name: "Audit Agent PAT" });
    expect(patRes.status).toBe(201);
    const { token } = (await patRes.json()) as { token: string };
    const authHeader = { Authorization: `Bearer ${token}` };

    // Create multi-sheet map with externalized image asset
    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    const sheet1Id = doc.sheets[0].id;
    const root1Id = doc.sheets[0].rootTopic.id;
    const branchA = createTopic("topic-alpha", "Alpha");
    const branchB = createTopic("topic-beta", "Beta");
    doc.sheets[0].rootTopic.children = [branchA, branchB];

    const sheet2 = createSheet("sheet-second", "Second Sheet", undefined, { structure: "logic" });
    const root2Id = sheet2.rootTopic.id;
    doc.sheets.push(sheet2);

    const assetId = "agent-kept-img";
    const dataBase64 = makeLargeRasterBase64(0x19, 6_200);
    doc.assets = {
      [assetId]: {
        resourceId: assetId,
        mimeType: "image/png",
        sha256: "c".repeat(64),
        dataBase64,
        width: 240,
        height: 160,
      },
    };
    doc.sheets[0].rootTopic.image = { resourceId: assetId, width: 240, height: 160, pos: "top" };

    expect((await req(`mindmaps/${mapId}`, "PUT", cookie, doc, { [OWNER_HEADER]: owner, "If-Match": '"0"' })).status).toBe(
      200,
    );

    // 1) Reject >24 ops and >10 addChildren items with 422 instead of silently truncating
    const tooManyOps = Array.from({ length: 25 }, (_, i) => ({
      kind: "setNote",
      targetTopicId: root1Id,
      markdown: `n-${i}`,
    }));
    expect((await req(`v1/maps/${mapId}/commands`, "POST", "", { ops: tooManyOps }, authHeader)).status).toBe(422);

    const tooManyChildren = [
      {
        kind: "addChildren",
        targetTopicId: root1Id,
        items: Array.from({ length: 11 }, (_, i) => ({ title: `Child ${i}` })),
      },
    ];
    expect((await req(`v1/maps/${mapId}/commands`, "POST", "", { ops: tooManyChildren }, authHeader)).status).toBe(422);

    // Unknown sheetId rejected with 422
    expect(
      (
        await req(
          `v1/maps/${mapId}/commands`,
          "POST",
          "",
          { sheetId: "missing-sheet", ops: [{ kind: "setTitle", targetTopicId: root1Id, title: "X" }] },
          authHeader,
        )
      ).status,
    ).toBe(422);

    // 2) Execute all newly aligned command kinds + rich addChildren fields on sheet 1, while keeping externalized image intact!
    const richOps = [
      {
        kind: "addChildren",
        targetTopicId: branchA.id,
        items: [
          {
            title: "Rich Leaf",
            note: "Detailed markdown note",
            task: { status: "in_progress", priority: 1, owner: "Ada" },
            properties: [
              { key: "Owner", value: "Platform" },
              { key: "Quarter", value: "Q3" },
            ],
            markers: ["priority:p1"],
            callout: "Key bottleneck",
            edgeLabel: "depends on",
            citations: [{ title: "RFC 9110", url: "https://www.rfc-editor.org/rfc/rfc9110", sourceType: "official" }],
            children: [{ title: "Nested Subtask", task: "blocked" }],
          },
        ],
      },
      {
        kind: "setProperties",
        targetTopicId: branchB.id,
        properties: [
          { key: "Cost", value: "$12k" },
          { key: "Team", value: "Core" },
        ],
      },
      { kind: "arrangeRootBranches", targetTopicId: root1Id, left: [branchB.id], right: [branchA.id] },
      { kind: "setBranchStructure", targetTopicId: branchA.id, structure: "timeline" },
      {
        kind: "setImage",
        targetTopicId: branchB.id,
        image: {
          url: "https://upload.wikimedia.org/wikipedia/commons/a/a7/React-icon.svg.png",
          sourceUrl: "https://en.wikipedia.org/wiki/React_(software)",
          alt: "Architecture icon",
        },
      },
      {
        kind: "setSummary",
        targetTopicId: root1Id,
        title: "Combined Scope",
        note: "Summary rationale note",
      },
      { kind: "setBoundary", targetTopicId: branchB.id, title: "Core Boundary" },
      {
        kind: "setProvenance",
        targetTopicId: branchB.id,
        origin: "source",
        citations: [{ title: "React Docs", url: "https://react.dev", sourceType: "official" }],
      },
      { kind: "setNote", targetTopicId: branchB.id, markdown: "Branch B markdown note" },
      { kind: "setStyle", paletteId: "aurora", skeletonId: "classic-cards" },
    ];
    const cmdRes = await req(`v1/maps/${mapId}/commands`, "POST", "", { ops: richOps }, authHeader);
    expect(cmdRes.status).toBe(200);
    const cmdJson = (await cmdRes.json()) as { appliedCount: number; revision: number };
    expect(cmdJson.appliedCount).toBeGreaterThanOrEqual(richOps.length);
    expect(cmdJson.revision).toBe(2);

    // Externalized raster asset ref is STILL present on mindmap after Agent command write!
    const keptAssetRefs = await env.DB.prepare(
      "SELECT ref_key AS refKey FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'mindmap' AND ref_key LIKE 'asset:%'",
    )
      .bind(mapId)
      .all<{ refKey: string }>();
    expect(keptAssetRefs.results).toHaveLength(1);
    expect(keptAssetRefs.results[0].refKey).toMatch(/^asset:[0-9a-f]{64}$/);

    // Target sheet 2 via optional `sheetId`
    const sheet2Cmd = await req(
      `v1/maps/${mapId}/commands`,
      "POST",
      "",
      { sheetId: sheet2.id, ops: [{ kind: "setTitle", targetTopicId: root2Id, title: "Updated Second Sheet Root" }] },
      authHeader,
    );
    expect(sheet2Cmd.status).toBe(200);

    const getSheet2 = await req(
      `v1/maps/${mapId}?sheetId=${encodeURIComponent(sheet2.id)}`,
      "GET",
      "",
      undefined,
      authHeader,
    );
    expect(getSheet2.status).toBe(200);
    const getSheet2Json = (await getSheet2.json()) as {
      outline: { sheetId: string; outline: { title: string }; sheets: Array<{ id: string }> };
    };
    expect(getSheet2Json.outline.sheetId).toBe(sheet2.id);
    expect(getSheet2Json.outline.outline.title).toBe("Updated Second Sheet Root");
    expect(getSheet2Json.outline.sheets).toHaveLength(2);

    // Verify full document fields persisted accurately
    const fullDocRes = await req(`mindmaps/${mapId}`, "GET", cookie, undefined, { [OWNER_HEADER]: owner });
    const fullDocPayload = (await fullDocRes.json()) as { revision: number; document: MindmapDocument };
    const fullDoc = fullDocPayload.document;
    expect(fullDoc.assets[assetId]?.dataBase64).toBe(dataBase64);
    const orderedRootChildren = fullDoc.sheets[0].rootTopic.children;
    expect(orderedRootChildren.map((c) => c.id)).toEqual(["topic-alpha", "topic-beta"]);
    expect(orderedRootChildren[0].direction).toBe("right");
    expect(orderedRootChildren[1].direction).toBe("left");
    const updatedA = orderedRootChildren[0];
    const updatedB = orderedRootChildren[1];
    expect(updatedA.structure).toBe("timeline");
    expect(updatedA.task?.status).toBeUndefined();
    expect(updatedA.children[0].task?.status).toBe("in_progress");
    expect(updatedA.children[0].properties).toEqual([
      { key: "Owner", value: "Platform" },
      { key: "Quarter", value: "Q3" },
    ]);
    expect(updatedA.children[0].callout?.title).toBeDefined();
    expect(updatedA.children[0].edgeLabel).toBe("depends on");
    expect(updatedA.children[0].children[0].task?.status).toBe("blocked");
    expect(fullDoc.sheets[0].summaries[0].topic.note?.text).toBe("Summary rationale note");
    const branchBImgId = updatedB.image?.resourceId;
    expect(branchBImgId).toBeTruthy();
    expect(fullDoc.assets[branchBImgId!]?.externalUrl).toBe(
      "https://upload.wikimedia.org/wikipedia/commons/a/a7/React-icon.svg.png",
    );

    // 3) GET /api/v1/maps/:id/reviews includes thread replies
    const threadRes = await req(
      `mindmaps/${mapId}/comments`,
      "POST",
      cookie,
      {
        sheetId: sheet1Id,
        topicId: root1Id,
        topicTitle: "Root",
        body: "Initial review question",
      },
      { [OWNER_HEADER]: owner },
    );
    expect(threadRes.status).toBe(201);
    const { id: threadId } = (await threadRes.json()) as { id: number };

    const replyRes = await req(
      `v1/maps/${mapId}/reviews/${threadId}/reply`,
      "POST",
      "",
      { body: "Agent follow-up answer", resolve: false },
      authHeader,
    );
    expect(replyRes.status).toBe(201);

    const reviewsRes = await req(`v1/maps/${mapId}/reviews`, "GET", "", undefined, authHeader);
    expect(reviewsRes.status).toBe(200);
    const reviewsBody = (await reviewsRes.json()) as {
      threads: Array<{ id: number; replies: Array<{ body: string }> }>;
    };
    const foundThread = reviewsBody.threads.find((t) => t.id === threadId);
    expect(foundThread?.replies).toEqual([expect.objectContaining({ body: "Agent follow-up answer" })]);

    // 4) Legacy inline map with embedded >=4 KiB image migrated by `runMaintenance` deduplicates assets into `asset:%` refs
    const legacyId = crypto.randomUUID();
    const legacyDoc = getTemplate("blank-organic").create();
    const legacyAssetId = "legacy-inline-img";
    const legacyBase64 = makeLargeRasterBase64(0x9c, 5_800);
    legacyDoc.assets = {
      [legacyAssetId]: {
        resourceId: legacyAssetId,
        mimeType: "image/png",
        sha256: "d".repeat(64),
        dataBase64: legacyBase64,
        width: 200,
        height: 120,
      },
    };
    legacyDoc.sheets[0].rootTopic.image = { resourceId: legacyAssetId, width: 200, height: 120, pos: "top" };
    await env.DB.prepare("INSERT INTO mindmaps (id, owner, title, revision, document) VALUES (?, ?, ?, 1, ?)")
      .bind(legacyId, owner, "Legacy Inline Map", JSON.stringify(legacyDoc))
      .run();

    const maint = await runMaintenance(env, { skipBackup: true });
    expect(maint.migratedLegacyMaps).toBeGreaterThanOrEqual(1);
    const legacyAssetRefs = await env.DB.prepare(
      "SELECT ref_key AS refKey FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'mindmap' AND ref_key LIKE 'asset:%'",
    )
      .bind(legacyId)
      .all<{ refKey: string }>();
    expect(legacyAssetRefs.results).toHaveLength(1);
    expect(legacyAssetRefs.results[0].refKey).toMatch(/^asset:[0-9a-f]{64}$/);
    const unpackedLegacy = await unpackDocument(
      env,
      env.DB,
      legacyId,
      (await env.DB.prepare("SELECT document FROM mindmaps WHERE id = ?").bind(legacyId).first<string>("document"))!,
    );
    expect(unpackedLegacy.assets[legacyAssetId]?.dataBase64).toBe(legacyBase64);
  });

  it("P1: AI search frame cap (2 MiB), SSRF IPv4 denylist, groundingPolicy='none', IncrementalJsonStreamScanner on ```json fences, and prompt budgets", async () => {
    // 1) Expanded IPv4 SSRF denylist (CGNAT 100.64.0.0/10, 192.0.0.0/24, 198.18.0.0/15, multicast/reserved 224+)
    expect(isPublicWebUrl("https://100.64.12.5/internal")).toBe(false);
    expect(isPublicWebUrl("https://100.127.255.254/internal")).toBe(false);
    expect(isPublicWebUrl("https://100.128.0.1/public")).toBe(true);
    expect(isPublicWebUrl("https://192.0.0.8/iana")).toBe(false);
    expect(isPublicWebUrl("https://198.18.0.1/bench")).toBe(false);
    expect(isPublicWebUrl("https://198.19.255.255/bench")).toBe(false);
    expect(isPublicWebUrl("https://224.0.0.1/mcast")).toBe(false);
    expect(isPublicWebUrl("https://255.255.255.255/bcast")).toBe(false);

    // 2) `resolveWebSearchDecision` honors `effectiveGroundingPolicy: "none"` unless `deep`, and gates non-visual generate_map media search
    const baseReq: WorkerAiRequest = {
      tier: "pro",
      intent: "generate_map",
      targetTopicId: "",
      prompt: "Team weekly meeting notes SOP",
      locale: "en",
    };
    expect(
      resolveWebSearchDecision(baseReq, {
        webSearchRequired: true,
        effectiveGroundingPolicy: "none",
      }),
    ).toEqual({
      shouldSearch: false,
      includeMediaSearch: false,
      includeXSearch: false,
      reason: "grounding_none",
    });
    expect(
      resolveWebSearchDecision(baseReq, {
        webSearchRequired: true,
        effectiveResearchMode: "deep",
        effectiveGroundingPolicy: "none",
      }).shouldSearch,
    ).toBe(true);
    expect(
      resolveWebSearchDecision(baseReq, {
        webSearchRequired: true,
        goalArchetype: "meeting_sop",
      }),
    ).toMatchObject({
      shouldSearch: true,
      includeMediaSearch: false,
    });

    // 3) `searchWithProGateway` accepts a >400 KiB SSE `response.completed` frame (under 2 MiB) without false INVALID_OUTPUT
    const padding = "x".repeat(450 * 1024);
    const completedEvent = {
      type: "response.completed",
      response: {
        id: "resp_large_frame",
        status: "completed",
        metadata_padding: padding,
        output: [
          {
            type: "web_search_call",
            status: "completed",
            action: { type: "search", query: "HTTP protocol specification" },
          },
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: "Verified synthesis summary.",
                annotations: [
                  {
                    type: "url_citation",
                    url: "https://developer.mozilla.org/en-US/docs/Web/HTTP",
                    title: "MDN HTTP Documentation",
                  },
                ],
              },
            ],
          },
        ],
      },
    };
    vi.stubGlobal("fetch", async () => {
      const sse = `event: response.completed\ndata: ${JSON.stringify(completedEvent)}\n\n`;
      return new Response(sse, { headers: { "Content-Type": "text/event-stream" } });
    });
    const searchOut = await searchWithProGateway(
      {
        ...env,
        PRO_LLM_BASE_URL: "https://search-large.test/v1",
        PRO_LLM_API_KEY: "test-key",
        PRO_LLM_MODEL: "gpt-5.4",
      } as Env,
      { tier: "pro", intent: "generate_map", targetTopicId: "", prompt: "HTTP protocol specification" },
      () => {},
      new AbortController().signal,
      { bypassCache: true, includeMediaSearch: false },
    );
    expect(searchOut.sources).toHaveLength(1);
    expect(searchOut.sources[0].url).toBe("https://developer.mozilla.org/en-US/docs/Web/HTTP");

    // 4) `IncrementalJsonStreamScanner` incrementally scans ```json fenced streams and strips trailing prose/fence
    const scanner = new IncrementalJsonStreamScanner();
    scanner.append("```json\n{\"root\":{\"title\":\"Fenced ");
    expect(scanner.isBalanced()).toBe(false);
    expect(scanner.parseStreamingPreview()).toEqual({ root: { title: "Fenced " } });
    scanner.append("Topic\",\"children\":[{\"title\":\"Leaf\"}]}}\n```\nTrailing explanation");
    expect(scanner.isBalanced()).toBe(true);
    expect(JSON.parse(scanner.getJsonSlice()!)).toEqual({
      root: { title: "Fenced Topic", children: [{ title: "Leaf" }] },
    });

    // 5) `isolateSourceTaskRequest` & `buildUserPrompt` bound huge outline/canvas metadata
    const giantOutline = {
      id: "root",
      title: "Root",
      children: Array.from({ length: 120 }, (_, i) => ({
        id: `n-${i}`,
        title: `Topic ${i} ${"detail ".repeat(30)}`,
      })),
    };
    const isolated = isolateSourceTaskRequest({
      tier: "pro",
      intent: "pitch_slide_op",
      targetTopicId: "n-1",
      prompt: "Refine slide",
      sourceTask: {
        version: 1,
        taskId: "t-1",
        mapId: crypto.randomUUID(),
        mode: "sources_only",
        selectionHash: "h",
        sources: [],
      },
      context: {
        sheetId: "s-1",
        structure: "mindmap",
        outline: giantOutline,
        summaries: Array.from({ length: 80 }, (_, i) => ({
          id: `sum-${i}`,
          parentTopicId: "root",
          topicIds: ["n-1"],
          title: `Summary ${i} ${"long ".repeat(40)}`,
        })),
      },
      pitchPayload: {
        stage: "slide_op",
        intent: { scenario: "executive_briefing", density: "balanced", groundingMode: "map_only" },
        signalDigest: "old",
      },
    });
    expect(isolated.pitchPayload!.signalDigest!.length).toBeLessThanOrEqual(12_100);

    const promptStr = buildUserPrompt({
      tier: "pro",
      intent: "expand",
      targetTopicId: "n-1",
      prompt: "Expand node",
      searchResults: [],
      context: {
        sheetId: "s-1",
        structure: "mindmap",
        outline: giantOutline,
        summaries: Array.from({ length: 80 }, (_, i) => ({
          id: `sum-${i}`,
          parentTopicId: "root",
          topicIds: ["n-1"],
          title: `Summary ${i} ${"long ".repeat(40)}`,
        })),
      },
    } as GroundedAiRequest);
    expect(promptStr.length).toBeLessThan(26_000);

    // 6) `ai.ts`: canceled user gets 403 PLAN_SUSPENDED & D1 failure fails closed (503) instead of falling back to free default quota
    await env.DB.prepare(
      "INSERT OR REPLACE INTO account_entitlements (user_sub, plan_tier, status, ai_daily_limit) VALUES ('canceled-audit-sub', 'pro', 'canceled', 0)",
    ).run();
    const suspendedRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ tier: "pro", intent: "expand", targetTopicId: "r", prompt: "x" }),
      }),
      env,
      "canceled-audit-sub",
      "/api/ai/stream",
    );
    expect(suspendedRes.status).toBe(403);

    const brokenDb = {
      batch: async () => {
        throw new Error("D1 disk I/O error");
      },
      prepare: () => ({
        bind: () => ({
          first: async () => ({ count: 0 }),
          run: async () => ({ meta: { changes: 1 } }),
        }),
      }),
    } as unknown as D1Database;
    const closedRes = await handleAi(
      new Request(`${origin}/api/ai/stream`, {
        method: "POST",
        headers: { Origin: origin, "Content-Type": "application/json" },
        body: JSON.stringify({ tier: "pro", intent: "expand", targetTopicId: "r", prompt: "x" }),
      }),
      { ...env, DB: brokenDb } as Env,
      "canceled-audit-sub",
      "/api/ai/stream",
    );
    expect(closedRes.status).toBe(503);
  });

  it("P1/P2: ai-chat accepts >256 KiB batch and compacts >64 KiB messages via Stage 6; notifications unreadOnly SQL pushdown finds old unread mentions; collab reviewRevision gates scans; workspace_activity is purged", async () => {
    const owner = "p2-owner";
    const peer = "p2-peer";
    const ownerCookie = await login(owner);
    const peerCookie = await login(peer);

    const wsRes = await req("workspaces", "POST", ownerCookie, { name: "P2 Workspace" });
    const { id: wsId } = (await wsRes.json()) as { id: string };

    await env.DB.prepare("INSERT INTO workspace_members (workspace_id, subject, role, email) VALUES (?, ?, 'editor', ?)")
      .bind(wsId, peer, `${peer}@example.test`)
      .run();

    const mapId = crypto.randomUUID();
    const doc = getTemplate("blank-organic").create();
    expect(
      (
        await req(
          `mindmaps/${mapId}`,
          "PUT",
          ownerCookie,
          doc,
          { [OWNER_HEADER]: owner, "If-Match": '"0"', "X-Loomind-Workspace": wsId },
        )
      ).status,
    ).toBe(200);

    // 1) `ai-chat.ts`: >256 KiB batch body succeeds, AND a message whose 24 search steps + 4,000 CJK chars exceed 64 KiB triggers Stage 6 content compaction to 1,200 chars while preserving search steps!
    const manySearchSteps = Array.from({ length: 24 }, (_, sIdx) => ({
      id: `step-compaction-long-identifier-${sIdx}`,
      phase: "search",
      title: `${"深度联网多视角交叉核验检索报告摘要标题".repeat(8)}-${sIdx}`,
      status: "done",
      sources: Array.from({ length: 12 }, (_, uIdx) => ({
        title: `${"权威官方文档与架构白皮书核心数据对照索引条目".repeat(5)}-${sIdx}-${uIdx}`,
        url: `https://docs.example.org/spec-${sIdx}/section-${uIdx}?topic=${"a".repeat(120)}`,
        domain: "docs.example.org",
        sourceType: "docs",
      })),
    }));
    const fillerMessages = Array.from({ length: 10 }, (_, i) => ({
      id: `msg-fill-${i}`,
      role: "user" as const,
      content: "补".repeat(12_000),
      createdAt: new Date(Date.now() + i).toISOString(),
    }));
    const chatBody = {
      messages: [
        ...fillerMessages,
        {
          id: "msg-stage6-compact",
          role: "assistant" as const,
          content: "答".repeat(4_000),
          steps: manySearchSteps,
          createdAt: new Date(Date.now() + 100).toISOString(),
        },
      ],
    };
    expect(new TextEncoder().encode(JSON.stringify(chatBody)).byteLength).toBeGreaterThan(300 * 1024);

    const chatRes = await req(`mindmaps/${mapId}/ai-chat`, "POST", ownerCookie, chatBody, { [OWNER_HEADER]: owner });
    expect(chatRes.status).toBe(200);
    const getChatRes = await req(`mindmaps/${mapId}/ai-chat`, "GET", ownerCookie, undefined, { [OWNER_HEADER]: owner });
    const getChatBody = (await getChatRes.json()) as {
      messages: Array<{ id: string; content: string; steps?: unknown[] }>;
    };
    const compactedMsg = getChatBody.messages.find((m) => m.id === "msg-stage6-compact")!;
    expect(compactedMsg).toBeDefined();
    expect(compactedMsg.content.length).toBe(1_200);
    expect(compactedMsg.steps?.length).toBe(24);

    // 2) `notifications.ts`: insert 1 old unread mention thread followed by 45 newer read mention threads on another map;
    //    `unreadOnly=1` must still return the old unread mention and accurate `unreadCount`!
    const readMapId = crypto.randomUUID();
    expect(
      (
        await req(
          `mindmaps/${readMapId}`,
          "PUT",
          ownerCookie,
          doc,
          { [OWNER_HEADER]: owner, "If-Match": '"0"', "X-Loomind-Workspace": wsId },
        )
      ).status,
    ).toBe(200);

    const oldThreadInsert = await env.DB.prepare(
      `INSERT INTO mindmap_review_threads (mindmap_id, sheet_id, topic_id, topic_title, body, author, created_at)
       VALUES (?, ?, ?, 'Root', 'Old unread mention!', ?, '2026-01-01T00:00:00.000Z')
       RETURNING id`,
    )
      .bind(mapId, doc.sheets[0].id, doc.sheets[0].rootTopic.id, `${peer}@example.test`)
      .first<{ id: number }>();
    await env.DB.prepare(
      `INSERT INTO mindmap_review_mentions (mindmap_id, thread_id, source_type, source_id, mentioned_email, created_at)
       VALUES (?, ?, 'thread', ?, ?, '2026-01-01T00:00:00.000Z')`,
    )
      .bind(mapId, oldThreadInsert!.id, oldThreadInsert!.id, `${owner}@example.test`)
      .run();

    for (let i = 0; i < 45; i++) {
      const ts = new Date(Date.parse("2026-02-01T00:00:00.000Z") + i * 1000).toISOString();
      const readThread = await env.DB.prepare(
        `INSERT INTO mindmap_review_threads (mindmap_id, sheet_id, topic_id, topic_title, body, author, created_at)
         VALUES (?, ?, ?, 'Root', ?, ?, ?)
         RETURNING id`,
      )
        .bind(readMapId, doc.sheets[0].id, doc.sheets[0].rootTopic.id, `Read mention ${i}`, `${peer}@example.test`, ts)
        .first<{ id: number }>();
      await env.DB.prepare(
        `INSERT INTO mindmap_review_mentions (mindmap_id, thread_id, source_type, source_id, mentioned_email, created_at)
         VALUES (?, ?, 'thread', ?, ?, ?)`,
      )
        .bind(readMapId, readThread!.id, readThread!.id, `${owner}@example.test`, ts)
        .run();
    }
    await env.DB.prepare(
      "INSERT INTO mindmap_review_reads (mindmap_id, user_sub, last_read_at) VALUES (?, ?, '2026-03-01T00:00:00.000Z')",
    )
      .bind(readMapId, owner)
      .run();

    const unreadNotifRes = await req("notifications?unreadOnly=1", "GET", ownerCookie, undefined, {
      [OWNER_HEADER]: owner,
    });
    expect(unreadNotifRes.status).toBe(200);
    const unreadNotif = (await unreadNotifRes.json()) as {
      unreadCount: number;
      unreadMentions: number;
      items: Array<{ kind: string; mapId: string; excerpt: string }>;
    };
    expect(
      unreadNotif.items.some(
        (it) => it.kind === "mention" && it.mapId === mapId && it.excerpt === "Old unread mention!",
      ),
    ).toBe(true);
    expect(unreadNotif.unreadMentions).toBe(1);
    expect(unreadNotif.unreadCount).toBeGreaterThanOrEqual(1);

    // 3) `collab.ts`: create a comment thread -> `POST /collab` returns `meta.reviewRevision`, and `GET /collab?reviewRevision=<matching>` short-circuits review counts while mismatched returns full counts
    const commentRes = await req(
      `mindmaps/${mapId}/comments`,
      "POST",
      peerCookie,
      {
        sheetId: doc.sheets[0].id,
        topicId: doc.sheets[0].rootTopic.id,
        topicTitle: "Root",
        body: "Collab review thread",
      },
      { [OWNER_HEADER]: peer },
    );
    expect(commentRes.status).toBe(201);

    const collabPostRes = await req(
      `mindmaps/${mapId}/collab`,
      "POST",
      ownerCookie,
      { peerId: "peer-1", name: "Owner", color: "#2563EBFF", selectedTopicIds: [] },
      { [OWNER_HEADER]: owner },
    );
    expect(collabPostRes.status).toBe(200);
    const collabPostBody = (await collabPostRes.json()) as { meta: { reviewRevision: number } };
    expect(collabPostBody.meta.reviewRevision).toBeGreaterThanOrEqual(1);
    const currentRev = collabPostBody.meta.reviewRevision;

    const fullCollabGet = await req(`mindmaps/${mapId}/collab?since=0&reviewRevision=0`, "GET", ownerCookie, undefined, {
      [OWNER_HEADER]: owner,
    });
    const fullCollabBody = (await fullCollabGet.json()) as {
      meta: { reviewRevision: number; openReviewCount: number; unreadReviewCount: number };
    };
    expect(fullCollabBody.meta.reviewRevision).toBe(currentRev);
    expect(fullCollabBody.meta.openReviewCount).toBe(2);
    expect(fullCollabBody.meta.unreadReviewCount).toBe(2);

    const fastCollabGet = await req(
      `mindmaps/${mapId}/collab?since=0&reviewRevision=${currentRev}`,
      "GET",
      ownerCookie,
      undefined,
      { [OWNER_HEADER]: owner },
    );
    const fastCollabBody = (await fastCollabGet.json()) as {
      meta: { reviewRevision: number; openReviewCount: number; unreadReviewCount: number };
    };
    expect(fastCollabBody.meta.reviewRevision).toBe(currentRev);
    expect(fastCollabBody.meta.openReviewCount).toBe(0);

    // 4) `workspace_activity` purge on workspace deletion and >90d maintenance GC
    await env.DB.prepare(
      "INSERT INTO workspace_activity (id, workspace_id, mindmap_id, actor_sub, action, created_at) VALUES (?, ?, NULL, ?, 'ancient_event', '2020-01-01T00:00:00.000Z')",
    )
      .bind(crypto.randomUUID(), wsId, owner)
      .run();
    const gcReport = await runMaintenance(env, { skipBackup: true });
    expect(gcReport.prunedWorkspaceActivity).toBeGreaterThanOrEqual(1);

    const delWsRes = await req(`workspaces/${wsId}`, "DELETE", ownerCookie);
    expect(delWsRes.status).toBe(200);
    const remainingWsActivity = await env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM workspace_activity WHERE workspace_id = ?",
    )
      .bind(wsId)
      .first<number>("cnt");
    expect(remainingWsActivity).toBe(0);
  });

  it("P1: packDocument deduplicates >=4 KiB raster assets by default even when CONTENT_BUCKET is bound", async () => {
    const doc = getTemplate("blank-organic").create();
    doc.assets = {
      a1: {
        resourceId: "a1",
        mimeType: "image/png",
        sha256: "e".repeat(64),
        dataBase64: makeLargeRasterBase64(0x42, 5_200),
        width: 100,
        height: 100,
      },
    };
    const packed = await packDocument(env, JSON.stringify(doc), "R2 Dedup Test", doc);
    expect(packed.assetBlobs).toBeDefined();
    expect(packed.assetBlobs).toHaveLength(1);
  });
});
