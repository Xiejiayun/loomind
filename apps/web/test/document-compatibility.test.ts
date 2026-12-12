import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy, type PlatformProxy } from "wrangler";
import { compileSmartPitchDeck, createDocument, createRichText, createSheet, createTopic, createTopicEvidenceBinding, type MindmapDocument } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";
import { handleDraft } from "../worker/drafts.js";
import { DOCUMENT_FEATURES_HEADER, SOURCE_EVIDENCE_FEATURE, sourceEvidenceProjection } from "../worker/document-compatibility.js";
import { HttpError } from "../worker/http.js";
import { LIVE_HEADER, OWNER_HEADER, type LiveCheckpoint } from "../src/drafts/shared.js";

const origin = "https://document-compatibility.test";
const owner = "compatibility-owner";
let platform: PlatformProxy<Env>;
let env: Env;

function statements(sql: string) {
  const result: string[] = [];
  let current = "", trigger = false;
  for (const line of sql.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith("--")) continue;
    current += `${line}\n`;
    if (/^CREATE\s+TRIGGER\b/i.test(current.trim())) trigger = true;
    if (trigger ? /\bEND\s*;\s*$/i.test(line) : line.trim().endsWith(";")) {
      result.push(current.trim().replace(/;$/, "")); current = ""; trigger = false;
    }
  }
  if (current.trim()) result.push(current.trim());
  return result;
}
beforeAll(async () => {
  platform = await getPlatformProxy<Env>({ configPath: fileURLToPath(new URL("./fixtures/wrangler.jsonc", import.meta.url)), persist: false, remoteBindings: false });
  env = { ...platform.env, AUTH_ORIGIN: origin };
  const directory = new URL("../migrations/", import.meta.url);
  for (const file of (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort()) {
    for (const sql of statements(await readFile(new URL(file, directory), "utf8"))) await env.DB.prepare(sql).run();
  }
}, 30_000);
afterAll(async () => { await platform?.dispose(); });

function fixture(markerOnly = false) {
  const claim = createTopic("claim", "Keep reliable saving", { provenance: { origin: "ai", evidenceRequired: false,
    citations: [{ id: "source-p1", sourceName: "Interview", sourceKind: "text", locator: "P1", quote: "Saving failed." }] } });
  const sheet = createSheet("sheet", "Decision", createTopic("root", "Decision", { children: [claim, createTopic("other", "Other branch")] }));
  sheet.sourceTask = { version: 1, taskId: "task-a", selectionHash: "a".repeat(64), mode: "sources_only" };
  const doc = createDocument([sheet]);
  if (markerOnly) delete claim.provenance;
  else {
    claim.provenance!.evidenceBinding = createTopicEvidenceBinding(sheet, claim.id, { kind: "generated",
      sources: [{ sourceId: "source", versionId: "v1", passageId: "source-p1", citationId: "source-p1" }],
    })!;
    sheet.pitchDeck = compileSmartPitchDeck(doc, { sheetId: sheet.id, locale: "en" });
    sheet.pitchDeck.slides[0].sourceCitations = structuredClone(claim.provenance!.citations!);
  }
  return doc;
}
function checkpoint(adapter: LoroSyncAdapter, room: string = crypto.randomUUID()): LiveCheckpoint {
  return { room, cursor: 0, snapshot: Buffer.from(adapter.exportSnapshot()).toString("base64") };
}
async function put(id: string, revision: number, body: unknown, options: { capable?: boolean; live?: "1" | "seed"; subject?: string } = {}) {
  const subject = options.subject ?? owner;
  try {
    return await handleDraft(new Request(`${origin}/api/mindmaps/${id}`, {
      method: "PUT", headers: { Origin: origin, "Content-Type": "application/json", "If-Match": `"${revision}"`, [OWNER_HEADER]: subject,
        "X-Loomind-Locale": "en", ...(options.capable ? { [DOCUMENT_FEATURES_HEADER]: SOURCE_EVIDENCE_FEATURE } : {}),
        ...(options.live ? { [LIVE_HEADER]: options.live } : {}) }, body: JSON.stringify(body),
    }), env, subject, id);
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    return Response.json({ error: error.message }, { status: error.status });
  }
}
async function read(id: string) {
  const response = await handleDraft(new Request(`${origin}/api/mindmaps/${id}`, { headers: { [OWNER_HEADER]: owner, [LIVE_HEADER]: "1" } }), env, owner, id);
  return response.json() as Promise<{ revision: number; document: MindmapDocument; checkpoint: LiveCheckpoint | null }>;
}

describe("saved source/evidence compatibility boundary (real local D1)", () => {
  it("rejects the old JSON projection without changing the saved document or history", async () => {
    const id = crypto.randomUUID(), doc = fixture();
    expect((await put(id, 0, doc)).status).toBe(200);
    const legacy = structuredClone(doc);
    delete legacy.sheets[0].sourceTask;
    delete legacy.sheets[0].rootTopic.children[0].provenance!.evidenceBinding;
    delete legacy.sheets[0].rootTopic.children[0].provenance!.evidenceRequired;
    for (const slide of legacy.sheets[0].pitchDeck!.slides) delete slide.sourceCitations;
    legacy.sheets[0].rootTopic.title = createRichText("Old parsed edit");
    const rejected = await put(id, 1, legacy);
    expect(rejected.status).toBe(426);
    expect(await rejected.json()).toMatchObject({ error: expect.stringContaining("Export your local copy") });
    expect(await read(id)).toEqual({ revision: 1, document: doc, checkpoint: null });
    const history = await env.DB.prepare("SELECT COUNT(*) AS count FROM mindmap_revisions WHERE mindmap_id = ?").bind(id).first<{ count: number }>();
    expect(history?.count).toBe(1);
  });

  it.each([false, true])("rejects old Loro JSON missing only the marker while its binary still retains it (marker-only: %s)", async (markerOnly) => {
    const id = crypto.randomUUID(), doc = fixture(markerOnly), adapter = new LoroSyncAdapter(doc);
    const initial = checkpoint(adapter);
    expect((await put(id, 0, { ...doc, checkpoint: initial }, { live: "1" })).status).toBe(200);
    adapter.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: "claim", title: createRichText("Old open session edit") });
    const oldProjection = structuredClone(adapter.getDocument());
    delete oldProjection.sheets[0].sourceTask;
    const next = checkpoint(adapter, initial.room);
    expect(LoroSyncAdapter.fromSnapshot(Buffer.from(next.snapshot, "base64")).getDocument().sheets[0].sourceTask).toEqual(doc.sheets[0].sourceTask);
    expect((await put(id, 1, { ...oldProjection, checkpoint: next }, { live: "1" })).status).toBe(426);
    expect(await read(id)).toEqual({ revision: 1, document: doc, checkpoint: initial });
  });

  it.each(["sourceTask", "evidenceBinding", "evidenceRequired", "sourceCitations"] as const)("protects %s independently, including an explicit false requirement", async (field) => {
    const id = crypto.randomUUID(), doc = fixture();
    expect((await put(id, 0, doc)).status).toBe(200);
    const next = structuredClone(doc);
    if (field === "sourceTask") delete next.sheets[0].sourceTask;
    else if (field === "sourceCitations") delete next.sheets[0].pitchDeck!.slides[0].sourceCitations;
    else delete next.sheets[0].rootTopic.children[0].provenance![field];
    expect((await put(id, 1, next)).status).toBe(426);
    expect((await read(id)).document).toEqual(doc);
  });

  it("allows ordinary legacy writes and seed creation", async () => {
    const id = crypto.randomUUID(), doc = fixture(true);
    delete doc.sheets[0].sourceTask;
    expect((await put(id, 0, doc)).status).toBe(200);
    doc.sheets[0].rootTopic.title = createRichText("Ordinary old edit");
    expect((await put(id, 1, doc)).status).toBe(200);
    const seed = checkpoint(new LoroSyncAdapter(doc));
    expect((await put(id, 2, { checkpoint: seed }, { live: "seed" })).status).toBe(200);
    expect(await read(id)).toEqual({ revision: 2, document: doc, checkpoint: seed });
  });

  it("keeps ordinary writes valid before the first feature checkpoint and rejects old projections after it commits", async () => {
    const id = crypto.randomUUID(), ordinary = fixture(true);
    const marker = ordinary.sheets[0].sourceTask!;
    delete ordinary.sheets[0].sourceTask;
    const legacy = new LoroSyncAdapter(ordinary), initial = checkpoint(legacy);
    expect((await put(id, 0, { ...ordinary, checkpoint: initial }, { live: "1" })).status).toBe(200);
    const capable = LoroSyncAdapter.fromSnapshot(legacy.exportSnapshot());

    // The feature change has not reached the old peer. Its ordinary edits remain writable.
    legacy.applyCommand({ type: "topic/setTitle", sheetId: "sheet", topicId: "claim", title: createRichText("Ordinary old edit before conversion") });
    expect((await put(id, 1, { ...legacy.getDocument(), checkpoint: checkpoint(legacy, initial.room) }, { live: "1" })).status).toBe(200);
    capable.importUpdates(legacy.exportUpdates(capable.getVersion()));
    capable.applyCommand({ type: "sheet/setSourceTask", sheetId: "sheet", sourceTask: marker });
    const prepared = capable.getDocument(), committed = checkpoint(capable, initial.room);
    expect((await put(id, 2, { ...prepared, checkpoint: committed }, { live: "1", capable: true })).status).toBe(200);

    // Only the acknowledged snapshot may now reach the old peer. The 4198904 Loro
    // projection omits this marker while retaining it in the binary checkpoint.
    legacy.importUpdates(capable.exportUpdates(legacy.getVersion()));
    legacy.applyCommand({ type: "topic/setNote", sheetId: "sheet", topicId: "claim", text: "Old edit after conversion" });
    const oldProjection = structuredClone(legacy.getDocument());
    delete oldProjection.sheets[0].sourceTask;
    const oldCheckpoint = checkpoint(legacy, initial.room);
    expect(LoroSyncAdapter.fromSnapshot(Buffer.from(oldCheckpoint.snapshot, "base64")).getDocument().sheets[0].sourceTask).toEqual(marker);
    expect((await put(id, 2, { ...oldProjection, checkpoint: oldCheckpoint }, { live: "1" })).status).toBe(409);
    expect((await put(id, 3, { ...oldProjection, checkpoint: oldCheckpoint }, { live: "1" })).status).toBe(426);
    expect(await read(id)).toEqual({ revision: 3, document: prepared, checkpoint: committed });
    expect(LoroSyncAdapter.fromSnapshot(Buffer.from(committed.snapshot, "base64")).getDocument()).toEqual(prepared);
  });

  it("preserves an ordinary old edit that wins CAS before the prepared first feature checkpoint", async () => {
    const id = crypto.randomUUID(), ordinary = fixture(true);
    const marker = ordinary.sheets[0].sourceTask!;
    delete ordinary.sheets[0].sourceTask;
    const legacy = new LoroSyncAdapter(ordinary), initial = checkpoint(legacy);
    expect((await put(id, 0, { ...ordinary, checkpoint: initial }, { live: "1" })).status).toBe(200);
    const capable = LoroSyncAdapter.fromSnapshot(legacy.exportSnapshot());
    capable.applyCommand({ type: "sheet/setSourceTask", sheetId: "sheet", sourceTask: marker });
    const prepared = capable.getDocument();
    legacy.applyCommand({ type: "topic/setNote", sheetId: "sheet", topicId: "claim", text: "Ordinary edit wins before feature save" });
    const saved = legacy.getDocument(), savedCheckpoint = checkpoint(legacy, initial.room);
    expect((await put(id, 1, { ...saved, checkpoint: savedCheckpoint }, { live: "1" })).status).toBe(200);
    expect((await put(id, 1, { ...prepared, checkpoint: checkpoint(capable, initial.room) }, { live: "1", capable: true })).status).toBe(409);
    expect(await read(id)).toEqual({ revision: 2, document: saved, checkpoint: savedCheckpoint });
    expect(capable.getDocument().sheets[0].sourceTask).toEqual(marker);
  });

  it("allows legacy writes preserving metadata despite unrelated edits, object ordering, and topic order", async () => {
    const id = crypto.randomUUID(), doc = fixture();
    expect((await put(id, 0, doc)).status).toBe(200);
    const next = structuredClone(doc);
    next.sheets[0].rootTopic.title = createRichText("Unrelated title");
    next.sheets[0].rootTopic.children.reverse();
    const task = next.sheets[0].sourceTask!;
    next.sheets[0].sourceTask = { mode: task.mode, selectionHash: task.selectionHash, taskId: task.taskId, version: task.version };
    expect(sourceEvidenceProjection(next.sheets)).toBe(sourceEvidenceProjection(doc.sheets));
    expect((await put(id, 1, next)).status).toBe(200);
    expect((await read(id)).document).toEqual(next);
  });

  it("requires feature awareness when seeding an existing feature document", async () => {
    const id = crypto.randomUUID(), doc = fixture(true);
    expect((await put(id, 0, doc)).status).toBe(200);
    const seed = checkpoint(new LoroSyncAdapter(doc));
    expect((await put(id, 1, { checkpoint: seed }, { live: "seed" })).status).toBe(426);
    expect((await read(id)).checkpoint).toBeNull();
    expect((await put(id, 1, { checkpoint: seed }, { live: "seed", capable: true })).status).toBe(200);
    expect(await read(id)).toEqual({ revision: 1, document: doc, checkpoint: seed });
  });

  it("allows capable clients to remove topics/sheets, replace a task, undo and restore older documents", async () => {
    const id = crypto.randomUUID(), original = fixture();
    original.sheets.push(createSheet("second-sheet", "Second", createTopic("second-root", "Second")));
    expect((await put(id, 0, original, { capable: true })).status).toBe(200);
    const deletedTopic = structuredClone(original);
    deletedTopic.sheets[0].rootTopic.children = [];
    delete deletedTopic.sheets[0].pitchDeck;
    expect((await put(id, 1, deletedTopic, { capable: true })).status).toBe(200);
    const replaced = structuredClone(deletedTopic);
    replaced.sheets[0].sourceTask = { version: 1, taskId: "new-task", selectionHash: "b".repeat(64), mode: "sources_plus_web" };
    expect((await put(id, 2, replaced, { capable: true })).status).toBe(200);
    expect((await put(id, 3, original, { capable: true })).status).toBe(200);
    const removedSheet = createDocument([original.sheets[1]]);
    expect((await put(id, 4, removedSheet, { capable: true })).status).toBe(200);
    expect((await put(id, 5, original, { capable: true })).status).toBe(200);
    const older = createDocument([createSheet("old-sheet", "Old backup", createTopic("old-root", "Old backup"))]);
    expect((await put(id, 6, older, { capable: true })).status).toBe(200);
    expect(await read(id)).toEqual({ revision: 7, document: older, checkpoint: null });
  });

  it("retains edit authorization and revision CAS for both declared and undeclared clients", async () => {
    const id = crypto.randomUUID(), doc = fixture();
    expect((await put(id, 0, doc)).status).toBe(200);
    await env.DB.prepare("INSERT INTO mindmap_members (mindmap_id, subject, role) VALUES (?, 'viewer', 'viewer')").bind(id).run();
    const stripped = fixture(true); delete stripped.sheets[0].sourceTask;
    for (const capable of [false, true]) {
      expect((await put(id, 1, stripped, { capable, subject: "viewer" })).status).toBe(403);
      expect((await put(id, 1, stripped, { capable, subject: "stranger" })).status).toBe(403);
    }
    expect((await put(id, 1, doc, { capable: true })).status).toBe(200);
    expect((await put(id, 1, stripped)).status).toBe(409);
    expect((await read(id)).document).toEqual(doc);
  });
});

it("covers floating and summary topic metadata and slide identities in the stable projection", () => {
  const doc = fixture();
  const sheet = doc.sheets[0];
  sheet.floatingTopics.push(createTopic("floating", "Floating", { provenance: { origin: "human", evidenceRequired: true } }));
  sheet.summaries.push({ id: "summary", parentId: "root", startIndex: 0, endIndex: 1, brace: "curly", topic: createTopic("summary-topic", "Summary", { provenance: { origin: "human", evidenceRequired: false } }) });
  const full = sourceEvidenceProjection(doc.sheets);
  const withoutSummary = structuredClone(doc);
  delete withoutSummary.sheets[0].summaries[0].topic.provenance;
  expect(sourceEvidenceProjection(withoutSummary.sheets)).not.toBe(full);
  const withoutFloating = structuredClone(doc);
  delete withoutFloating.sheets[0].floatingTopics[0].provenance;
  expect(sourceEvidenceProjection(withoutFloating.sheets)).not.toBe(full);
  const changedSlide = structuredClone(doc);
  changedSlide.sheets[0].pitchDeck!.slides[0].slideId = "different-slide";
  expect(sourceEvidenceProjection(changedSlide.sheets)).not.toBe(full);
});
