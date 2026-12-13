import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import {
  createRichText,
  createTopicEvidenceBinding,
  getTemplate,
  getTopicEvidenceState,
  MindmapDocumentSchema,
  type MindmapDocument,
} from "@mindmap/core";
import worker from "../worker/auth.js";
import { publicDocument, remapCopiedPublicDocument, summarizePublicDisclosure } from "../worker/public-links.js";
import { OWNER_HEADER } from "../src/drafts/shared.js";

const origin = "https://loomind-disclosure.test";
const client = "disclosure-test.apps.googleusercontent.com";
const tokenKey = await generateKeyPair("RS256");
const publicKey = { ...await exportJWK(tokenKey.publicKey), alg: "RS256", kid: "disclosure-fixture" };

let platform: PlatformProxy<Env>;
let env: Env;

function splitSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inTrigger = false;
  for (const rawLine of sql.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("--")) continue;
    current = current ? `${current}\n${rawLine}` : rawLine;
    if (/^CREATE\s+TRIGGER\b/i.test(current.trim())) inTrigger = true;
    if (inTrigger) {
      if (/\bEND\s*;\s*$/i.test(line)) {
        statements.push(current.trim().replace(/;$/, ""));
        current = "";
        inTrigger = false;
      }
    } else if (line.endsWith(";")) {
      statements.push(current.trim().replace(/;$/, ""));
      current = "";
    }
  }
  if (current.trim()) statements.push(current.trim().replace(/;$/, ""));
  return statements;
}

async function req(
  path: string,
  method = "GET",
  cookie = "",
  body?: unknown,
  headers?: Record<string, string>,
  customEnv = env,
) {
  return worker.fetch(new Request(`${origin}/api/${path}`, {
    method,
    headers: {
      Origin: origin,
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), customEnv);
}

async function login(sub: string): Promise<string> {
  const ch = await req("auth/challenge", "POST");
  expect(ch.status).toBe(200);
  const { nonce } = await ch.json() as { nonce: string };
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
  }).setProtectedHeader({ alg: "RS256", kid: "disclosure-fixture" }).sign(tokenKey.privateKey);
  const res = await req("auth/google", "POST", chCookie, { credential, turnstileToken: crypto.randomUUID() });
  expect(res.status).toBe(200);
  return res.headers.getSetCookie()[0].split(";")[0];
}

function makeRichDecisionDoc(): MindmapDocument {
  const doc = getTemplate("blank-organic").create();
  const sheet = doc.sheets[0];
  sheet.id = "sheet-main";
  doc.activeSheetId = sheet.id;
  sheet.rootTopic.id = "root-1";
  sheet.rootTopic.title = createRichText("Q4 Expansion Decision");
  sheet.sourceTask = {
    version: 1,
    taskId: "task_private_001",
    selectionHash: "a".repeat(64),
    mode: "sources_only",
  };
  sheet.intent = {
    goal: "Evaluate EU launch",
    audience: "INTERNAL_EXEC_TEAM",
    sourceSummary: "PRIVATE_SOURCE_SUMMARY",
  };

  const citedTopicId = "topic-claim";
  const linkedTopicId = "topic-other";
  sheet.rootTopic.children = [
    {
      id: citedTopicId,
      title: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              {
                type: "text",
                text: "Compliance takes 14 weeks",
                marks: [{ type: "link", attrs: { href: "https://loomind.test/app/mindmaps/11111111-1111-4111-8111-111111111111" } }],
              },
            ],
          },
        ],
      },
      note: { format: "markdown", text: "PRIVATE_TOPIC_NOTE_BODY" },
      task: { status: "in_progress", owner: "alice@internal.corp", dueDate: "2026-12-30" },
      href: { kind: "mapTopic", mapId: "11111111-1111-4111-8111-111111111111", target: "other-node", label: "Private cross-map" },
      image: { resourceId: "img-used", width: 200, height: 100, pos: "top" },
      provenance: {
        origin: "ai",
        evidenceRequired: true,
        citations: [
          {
            id: "cit-1",
            sourceName: "Confidential Legal Memo.pdf",
            sourceKind: "pdf",
            locator: "Page 4 / Para 2",
            quote: "PRIVATE_VERBATIM_LEGAL_EXCERPT_ONLY_FOR_EXCERPTS_MODE",
            url: "https://intranet.example.test/legal/memo",
            page: 4,
          },
        ],
      },
      children: [],
    },
    {
      id: linkedTopicId,
      title: createRichText("Partner channel option"),
      href: { kind: "topic", target: citedTopicId, label: "See compliance" },
      children: [],
    },
  ];

  // Attach an explicit "reviewed" binding on the source document so we verify it is NEVER exposed publicly
  // and NEVER inherited as "reviewed" after copying.
  const reviewedBinding = createTopicEvidenceBinding(sheet, citedTopicId, {
    kind: "reviewed",
    reviewedAt: "2026-12-10T10:00:00.000Z",
    sources: [{ citationId: "cit-1", sourceId: "src-1", versionId: "ver-1", passageId: "cit-1" }],
  });
  expect(reviewedBinding).not.toBeNull();
  sheet.rootTopic.children[0].provenance!.evidenceBinding = reviewedBinding!;

  sheet.relationships = [
    { id: "rel-1", fromId: linkedTopicId, toId: citedTopicId, semanticKind: "depends", title: "Blocked by" },
  ];
  sheet.boundaries = [
    { id: "bd-1", target: { kind: "subtree", topicId: citedTopicId }, shape: "rounded", title: "Critical path" },
  ];

  doc.assets = {
    "img-used": {
      resourceId: "img-used",
      mimeType: "image/png",
      width: 200,
      height: 100,
      sha256: "usedsha",
      dataBase64: "AA==",
      sourceUrl: "https://private-storage.example.test/secret-image.png",
      alt: "INTERNAL_SECRET_ALT",
    },
    "img-unused": {
      resourceId: "img-unused",
      mimeType: "image/png",
      width: 10,
      height: 10,
      sha256: "unusedsha",
      dataBase64: "BB==",
      sourceUrl: "https://private-storage.example.test/orphan.png",
    },
  };

  sheet.pitchDeck = {
    version: 2,
    deckId: "deck-1",
    title: "Q4 Expansion Decision",
    mode: "offline_smart",
    generatedAt: "2026-12-10T10:00:00.000Z",
    intent: {
      scenario: "decision_review",
      audience: "PRIVATE_BOARD",
      goal: "PRIVATE_GOAL",
      density: "balanced",
      groundingMode: "with_sources",
    },
    theme: { themeId: "editorial-porcelain" },
    slides: [
      {
        slideId: "slide-1",
        archetype: "evidence-quote",
        headline: "Compliance drives EU launch timeline",
        headlineEpistemic: "synthesis",
        blocks: [
          {
            kind: "quote",
            id: "q-blk-1",
            verbatim: "PRIVATE_SLIDE_QUOTE_VERBATIM",
            attribution: "Confidential Legal Memo.pdf",
            citationId: "cit-1",
            locator: "Page 4 / Para 2",
            implication: {
              text: "Launch cannot precede certification.",
              epistemic: "source",
              sourceRefs: [{ topicId: citedTopicId, field: "citation", citationId: "cit-1", locator: "Page 4 / Para 2" }],
            },
          },
          {
            kind: "timeline",
            id: "tl-blk-1",
            items: [
              {
                step: "01",
                title: "Audit",
                owner: "alice@internal.corp",
                detail: {
                  text: "Begin legal review",
                  epistemic: "source",
                  sourceRefs: [{ topicId: citedTopicId, citationId: "cit-1", locator: "Page 4 / Para 2" }],
                },
              },
            ],
          },
        ],
        speakerNotes: {
          openingHook: "PRIVATE_HOOK",
          talkingPoints: ["Point 1"],
          caveatsAndSources: ["Confidential Legal Memo.pdf p.4"],
        },
        sourceCitations: [
          {
            id: "cit-1",
            sourceName: "Confidential Legal Memo.pdf",
            sourceKind: "pdf",
            locator: "Page 4 / Para 2",
            quote: "PRIVATE_SLIDE_SOURCE_CITATION_EXCERPT",
          },
        ],
        sourceTopicIds: [citedTopicId],
        sourceHashes: { [citedTopicId]: "h1" },
      },
    ],
  };

  expect(MindmapDocumentSchema.safeParse(doc).success).toBe(true);
  return doc;
}

beforeAll(async () => {
  platform = await getPlatformProxy<Env>({
    configPath: fileURLToPath(new URL("./fixtures/wrangler-r2.jsonc", import.meta.url)),
    persist: false,
    remoteBindings: false,
  });
  const migrationsDir = new URL("../migrations/", import.meta.url);
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    const sql = await readFile(new URL(file, migrationsDir), "utf8");
    for (const stmt of splitSqlStatements(sql)) {
      await platform.env.DB.prepare(stmt).run();
    }
  }
  env = {
    ...platform.env,
    AUTH_ORIGIN: origin,
    GOOGLE_CLIENT_ID: client,
    TURNSTILE_SITE_KEY: "test-site",
    TURNSTILE_SECRET: "test-secret",
    SESSION_SECRET: "test-only-disclosure-session-secret-32-bytes",
    AI_ALLOW_MOCK: "true",
    AI_PRO_DAILY_LIMIT: "10",
  };
  const realFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [publicKey] });
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      return Response.json({ success: true, hostname: "loomind-disclosure.test", action: "google_login" });
    }
    const host = new URL(input instanceof Request ? input.url : url).hostname;
    if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") return realFetch(input, init);
    throw new Error(`Unexpected outbound fetch: ${url}`);
  });
}, 30_000);

afterAll(async () => {
  vi.unstubAllGlobals();
  await platform?.dispose();
});

describe("Decision Brief T09: 3-level public citation disclosure & controlled copy", () => {
  it("projects none / metadata / excerpts strictly server-side without private leaks and produces valid MindmapDocuments", () => {
    const original = makeRichDecisionDoc();
    const originalJson = JSON.stringify(original);

    // 1. citations = "none" + hideNotes = true
    const noneDoc = publicDocument(original, { citations: "none", hideNotes: true });
    expect(MindmapDocumentSchema.safeParse(noneDoc).success).toBe(true);
    const noneJson = JSON.stringify(noneDoc);
    expect(noneJson).not.toContain("PRIVATE_TOPIC_NOTE_BODY");
    expect(noneJson).not.toContain("PRIVATE_VERBATIM_LEGAL_EXCERPT");
    expect(noneJson).not.toContain("Confidential Legal Memo.pdf");
    expect(noneJson).not.toContain("PRIVATE_SLIDE_QUOTE_VERBATIM");
    expect(noneJson).not.toContain("PRIVATE_SLIDE_SOURCE_CITATION_EXCERPT");
    expect(noneJson).not.toContain("task_private_001");
    expect(noneJson).not.toContain("alice@internal.corp");
    expect(noneJson).not.toContain("11111111-1111-4111-8111-111111111111");
    expect(noneJson).not.toContain("secret-image.png");
    expect(noneJson).not.toContain("INTERNAL_SECRET_ALT");
    expect(noneJson).not.toContain("img-unused");
    expect(noneJson).not.toContain("evidenceBinding");
    expect(noneDoc.sheets[0].rootTopic.children[0].provenance?.citations).toBeUndefined();
    expect(noneDoc.sheets[0].pitchDeck?.slides[0].blocks.some((b) => b.kind === "quote")).toBe(false);
    expect(noneDoc.sheets[0].pitchDeck?.slides[0].sourceCitations).toBeUndefined();
    expect(Object.keys(noneDoc.assets)).toEqual(["img-used"]);

    // 2. citations = "metadata" + hideNotes = false -> source names & locators visible, excerpts stripped
    const metaDoc = publicDocument(original, { citations: "metadata", hideNotes: false });
    expect(MindmapDocumentSchema.safeParse(metaDoc).success).toBe(true);
    const metaJson = JSON.stringify(metaDoc);
    expect(metaJson).toContain("Confidential Legal Memo.pdf");
    expect(metaJson).toContain("Page 4 / Para 2");
    expect(metaJson).not.toContain("PRIVATE_VERBATIM_LEGAL_EXCERPT");
    expect(metaJson).not.toContain("PRIVATE_SLIDE_QUOTE_VERBATIM");
    expect(metaJson).not.toContain("PRIVATE_SLIDE_SOURCE_CITATION_EXCERPT");
    expect(metaJson).not.toContain("task_private_001");
    expect(metaJson).not.toContain("alice@internal.corp");
    expect(metaJson).not.toContain("evidenceBinding");
    expect(metaDoc.sheets[0].rootTopic.children[0].provenance?.citations?.[0].quote).toBeUndefined();
    expect(metaDoc.sheets[0].pitchDeck?.slides[0].sourceCitations?.[0].quote).toBeUndefined();
    expect(metaDoc.sheets[0].pitchDeck?.slides[0].blocks.some((b) => b.kind === "quote")).toBe(false);

    // 3. citations = "excerpts" + hideNotes = false -> excerpts retained, but internal metadata still stripped
    const excerptDoc = publicDocument(original, { citations: "excerpts", hideNotes: false });
    expect(MindmapDocumentSchema.safeParse(excerptDoc).success).toBe(true);
    const excerptJson = JSON.stringify(excerptDoc);
    expect(excerptJson).toContain("PRIVATE_VERBATIM_LEGAL_EXCERPT_ONLY_FOR_EXCERPTS_MODE");
    expect(excerptJson).toContain("PRIVATE_SLIDE_QUOTE_VERBATIM");
    expect(excerptJson).toContain("PRIVATE_SLIDE_SOURCE_CITATION_EXCERPT");
    expect(excerptJson).not.toContain("task_private_001");
    expect(excerptJson).not.toContain("alice@internal.corp");
    expect(excerptJson).not.toContain("11111111-1111-4111-8111-111111111111");
    expect(excerptJson).not.toContain("evidenceBinding");

    // 4. citations = "excerpts" + hideNotes = true -> notes & pitch sourceCitations still redacted when hideNotes is true
    const excerptHiddenNotes = publicDocument(original, { citations: "excerpts", hideNotes: true });
    expect(JSON.stringify(excerptHiddenNotes)).not.toContain("PRIVATE_TOPIC_NOTE_BODY");
    expect(excerptHiddenNotes.sheets[0].pitchDeck?.slides[0].sourceCitations).toBeUndefined();
    expect(excerptHiddenNotes.sheets[0].rootTopic.children[0].provenance?.citations?.[0].quote).toContain("PRIVATE_VERBATIM");

    // 5. Preview summary counts stripped items accurately & input never mutated
    const summary = summarizePublicDisclosure(original, noneDoc, {
      citations: "none",
      hideNotes: true,
      allowCopy: false,
      pinnedRevision: null,
      revision: 1,
    });
    expect(summary.strippedNotes).toBe(1);
    expect(summary.strippedCitations).toBe(2);
    expect(summary.strippedQuotes).toBe(3);
    expect(summary.strippedCrossMapLinks).toBe(1);
    expect(summary.strippedTaskOwners).toBe(1);
    expect(summary.strippedSourceTasks).toBe(1);
    expect(JSON.stringify(original)).toBe(originalJson);
  });

  it("remaps all IDs cleanly on copy and revalidates evidence bindings as non-reviewed", () => {
    const original = makeRichDecisionDoc();
    const projected = publicDocument(original, { citations: "excerpts", hideNotes: false });
    const copied = remapCopiedPublicDocument(projected);
    expect(MindmapDocumentSchema.safeParse(copied).success).toBe(true);

    const origSheet = original.sheets[0];
    const copiedSheet = copied.sheets[0];
    expect(copiedSheet.id).not.toBe(origSheet.id);
    expect(copied.activeSheetId).toBe(copiedSheet.id);
    expect(copiedSheet.rootTopic.id).not.toBe(origSheet.rootTopic.id);
    expect(copiedSheet.sourceTask).toBeUndefined();

    const copiedClaim = copiedSheet.rootTopic.children[0];
    const copiedOther = copiedSheet.rootTopic.children[1];
    expect(copiedClaim.id).not.toBe("topic-claim");
    expect(copiedOther.id).not.toBe("topic-other");
    expect(copiedOther.href).toEqual({ kind: "topic", target: copiedClaim.id, label: "See compliance" });
    expect(copiedSheet.relationships[0].fromId).toBe(copiedOther.id);
    expect(copiedSheet.relationships[0].toId).toBe(copiedClaim.id);
    expect(copiedSheet.boundaries[0].target).toEqual({ kind: "subtree", topicId: copiedClaim.id });
    expect(copiedSheet.pitchDeck?.slides[0].sourceTopicIds).toEqual([copiedClaim.id]);

    // Evidence binding on copied topic must be freshly computed as `bound` (generated), NEVER `reviewed`.
    expect(copiedClaim.provenance?.evidenceBinding?.kind).toBe("generated");
    expect(copiedClaim.provenance?.evidenceBinding?.reviewedAt).toBeUndefined();
    expect(getTopicEvidenceState(copiedSheet, copiedClaim.id)).toEqual({ status: "bound", reasons: [] });
  });

  it("enforces disclosure ETag isolation, preview endpoint, authoritative revocation with KV, pinned revisions, and controlled copy", async () => {
    const owner = "t09-owner";
    const reader = "t09-reader";
    const ownerCookie = await login(owner);
    const readerCookie = await login(reader);
    const mapId = crypto.randomUUID();
    const docV1 = makeRichDecisionDoc();

    // Save rev 1 (with private citation) and rev 2 (with updated root title & extra private note)
    expect((await req(`mindmaps/${mapId}`, "PUT", ownerCookie, docV1, {
      [OWNER_HEADER]: owner,
      "If-Match": '"0"',
    })).status).toBe(200);

    const docV2 = structuredClone(docV1);
    docV2.sheets[0].rootTopic.title = createRichText("UNPUBLISHED_DRAFT_V2_SECRET");
    expect((await req(`mindmaps/${mapId}`, "PUT", ownerCookie, docV2, {
      [OWNER_HEADER]: owner,
      "If-Match": '"1"',
    })).status).toBe(200);

    // 1. Owner previews disclosure before publishing
    const previewRes = await req(`mindmaps/${mapId}/public-link/preview`, "POST", ownerCookie, {
      citations: "none",
      hideNotes: true,
      pinnedRevision: 1,
    });
    expect(previewRes.status).toBe(200);
    const previewBody = await previewRes.json() as {
      summary: { citations: string; strippedCitations: number; strippedQuotes: number; revision: number };
      document: MindmapDocument;
    };
    expect(previewBody.summary.citations).toBe("none");
    expect(previewBody.summary.revision).toBe(1);
    expect(previewBody.summary.strippedCitations).toBe(2);
    expect(JSON.stringify(previewBody.document)).not.toContain("UNPUBLISHED_DRAFT_V2_SECRET");
    expect(JSON.stringify(previewBody.document)).not.toContain("Confidential Legal Memo.pdf");

    // 2. Publish pinned revision 1 with citations="none", hideNotes=true, allowCopy=false
    const pub1 = await req(`mindmaps/${mapId}/public-link`, "PUT", ownerCookie, {
      citations: "none",
      hideNotes: true,
      allowCopy: false,
      pinnedRevision: 1,
    });
    expect(pub1.status).toBe(200);
    const { token, controls } = await pub1.json() as {
      token: string;
      controls: { citations: string; hideNotes: boolean; allowCopy: boolean; pinnedRevision: number };
    };
    expect(controls).toMatchObject({ citations: "none", hideNotes: true, allowCopy: false, pinnedRevision: 1 });

    // 3. Anonymous read sees pinned v1 without citations or v2 draft
    const readNone = await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${token}` });
    expect(readNone.status).toBe(200);
    const etagNone = readNone.headers.get("ETag")!;
    expect(etagNone).toContain("c_none");
    const nonePayload = await readNone.json() as {
      revision: number;
      document: MindmapDocument;
      publicMeta: { citations: string; hideNotes: boolean; allowCopy: boolean; pinnedRevision: number };
    };
    expect(nonePayload.revision).toBe(1);
    expect(nonePayload.publicMeta).toEqual({ citations: "none", hideNotes: true, allowCopy: false, pinnedRevision: 1 });
    expect(JSON.stringify(nonePayload.document)).not.toContain("UNPUBLISHED_DRAFT_V2_SECRET");
    expect(JSON.stringify(nonePayload.document)).not.toContain("Confidential Legal Memo.pdf");

    // 4. Switching disclosure policy to metadata + allowCopy=true changes ETag (old If-None-Match must NOT return 304!)
    const pub2 = await req(`mindmaps/${mapId}/public-link`, "PUT", ownerCookie, {
      citations: "metadata",
      hideNotes: false,
      allowCopy: true,
      pinnedRevision: 1,
    });
    expect(pub2.status).toBe(200);

    const readMetaWithOldEtag = await req(`public-maps/${mapId}`, "GET", "", undefined, {
      Authorization: `Bearer ${token}`,
      "If-None-Match": etagNone,
    });
    expect(readMetaWithOldEtag.status).toBe(200);
    const etagMeta = readMetaWithOldEtag.headers.get("ETag")!;
    expect(etagMeta).not.toBe(etagNone);
    expect(etagMeta).toContain("c_metadata-cp1");
    const metaPayload = await readMetaWithOldEtag.json() as { document: MindmapDocument; publicMeta: { allowCopy: boolean } };
    expect(metaPayload.publicMeta.allowCopy).toBe(true);
    expect(JSON.stringify(metaPayload.document)).toContain("Confidential Legal Memo.pdf");
    expect(JSON.stringify(metaPayload.document)).not.toContain("PRIVATE_VERBATIM_LEGAL_EXCERPT");

    // Matching current ETag returns 304
    const notModified = await req(`public-maps/${mapId}`, "GET", "", undefined, {
      Authorization: `Bearer ${token}`,
      "If-None-Match": etagMeta,
    });
    expect(notModified.status).toBe(304);

    // 5. Copy endpoint checks auth, allowCopy, and copies ONLY the projected pinned revision with fresh IDs
    const unauthCopy = await req(`public-maps/${mapId}/copy`, "POST", "", {}, { Authorization: `Bearer ${token}` });
    expect(unauthCopy.status).toBe(401);

    const copyOk = await req(`public-maps/${mapId}/copy`, "POST", readerCookie, {}, { Authorization: `Bearer ${token}` });
    expect(copyOk.status).toBe(201);
    const copiedMeta = await copyOk.json() as { id: string; title: string; revision: number };
    expect(copiedMeta.id).not.toBe(mapId);
    expect(copiedMeta.revision).toBe(1);

    // Reader can open their newly copied Personal map; it has metadata citations, NO private excerpts, NO v2 draft, NO sourceTask
    const readerRead = await req(`mindmaps/${copiedMeta.id}`, "GET", readerCookie, undefined, { [OWNER_HEADER]: reader });
    expect(readerRead.status).toBe(200);
    const readerDraft = await readerRead.json() as { revision: number; document: MindmapDocument };
    const readerJson = JSON.stringify(readerDraft.document);
    expect(readerJson).toContain("Q4 Expansion Decision");
    expect(readerJson).toContain("Confidential Legal Memo.pdf");
    expect(readerJson).not.toContain("PRIVATE_VERBATIM_LEGAL_EXCERPT");
    expect(readerJson).not.toContain("UNPUBLISHED_DRAFT_V2_SECRET");
    expect(readerJson).not.toContain("task_private_001");
    expect(readerJson).not.toContain("alice@internal.corp");
    expect(readerDraft.document.sheets[0].id).not.toBe("sheet-main");

    // 6. Disabling allowCopy immediately blocks copying (403) while keeping read-only access
    expect((await req(`mindmaps/${mapId}/public-link`, "PUT", ownerCookie, { allowCopy: false })).status).toBe(200);
    const copyForbidden = await req(`public-maps/${mapId}/copy`, "POST", readerCookie, {}, { Authorization: `Bearer ${token}` });
    expect(copyForbidden.status).toBe(403);

    // 7. Authoritative revocation check: even if a stale KV entry is still present at an edge POP,
    // revoking in D1 immediately denies both read and copy for explicit disclosure links.
    const staleKvSnapshot = await env.PUBLIC_LINKS_KV!.get(`pub:${mapId}`);
    expect(staleKvSnapshot).toBeTruthy();
    expect((await req(`mindmaps/${mapId}/public-link`, "DELETE", ownerCookie)).status).toBe(200);
    // Simulate stale KV entry remaining at another POP after revocation:
    await env.PUBLIC_LINKS_KV!.put(`pub:${mapId}`, staleKvSnapshot!);
    const deniedRead = await req(`public-maps/${mapId}`, "GET", "", undefined, { Authorization: `Bearer ${token}` });
    expect(deniedRead.status).toBe(404);
    const deniedCopy = await req(`public-maps/${mapId}/copy`, "POST", readerCookie, {}, { Authorization: `Bearer ${token}` });
    expect(deniedCopy.status).toBe(404);
  });
});
