import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { expect, type Page, type TestInfo } from "@playwright/test";
import type { MindmapDocument } from "@mindmap/core";
import { LoroSyncAdapter } from "@mindmap/core/loro";

export type BinaryDraft = { document: MindmapDocument; snapshot: number[]; localGen: number; updatedAt: number };
export type BinarySynced = { document: MindmapDocument; snapshot: number[]; revision: number; updatedAt: number };

/** A clean collaborator persists cloud checkpoints, not an unsaved draft record. */
export async function readBinarySynced(page: Page, deckId: string): Promise<BinarySynced | null> {
  return page.evaluate(id => new Promise<BinarySynced | null>((resolve, reject) => {
    const request = indexedDB.open("loomind-db");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("docs", "readonly").objectStore("docs").getAll();
      read.onerror = () => { db.close(); reject(read.error); };
      read.onsuccess = () => {
        db.close();
        const synced = read.result.filter(record => record.kind === "synced" && record.document?.sheets?.[0]?.pitchDeck?.deckId === id)
          .sort((left, right) => right.revision - left.revision || right.updatedAt - left.updatedAt)[0];
        resolve(synced ? { document: synced.document, revision: synced.revision, updatedAt: synced.updatedAt,
          snapshot: synced.liveCheckpoint?.snapshot instanceof Uint8Array ? Array.from(synced.liveCheckpoint.snapshot) : [],
        } : null);
      };
    };
  }), deckId);
}

export async function verifySyncedBinaryPersistence(page: Page, testInfo: TestInfo, name: string, expected: MindmapDocument) {
  const deckId = expected.sheets[0].pitchDeck!.deckId;
  await expect.poll(async () => {
    const synced = await readBinarySynced(page, deckId);
    return { slides: synced?.document.sheets[0].pitchDeck!.slides, hasSnapshot: (synced?.snapshot.length ?? 0) > 0 };
  }).toEqual({ slides: expected.sheets[0].pitchDeck!.slides, hasSnapshot: true });
  const synced = await readBinarySynced(page, deckId);
  if (!synced?.snapshot.length) throw new Error("Missing actual persisted synced Loro checkpoint");
  const bytes = new Uint8Array(synced.snapshot); const reconstructed = LoroSyncAdapter.fromSnapshot(bytes).getDocument();
  expect(reconstructed, "Independently decoded synced checkpoint preserves the entire received document").toEqual(synced.document);
  expect(reconstructed.sheets[0].pitchDeck!.slides).toEqual(expected.sheets[0].pitchDeck!.slides);
  await writeFile(testInfo.outputPath(`${name}.loro.bin`), bytes);
  await writeFile(testInfo.outputPath(`${name}.json`), JSON.stringify({
    kind: "synced", revision: synced.revision, updatedAt: synced.updatedAt,
    snapshotSha256: createHash("sha256").update(bytes).digest("hex"), document: reconstructed,
  }, null, 2));
}

export async function readBinaryDraft(page: Page, deckId: string): Promise<BinaryDraft | null> {
  return page.evaluate(id => new Promise<BinaryDraft | null>((resolve, reject) => {
    const request = indexedDB.open("loomind-db");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("docs", "readonly").objectStore("docs").getAll();
      read.onerror = () => { db.close(); reject(read.error); };
      read.onsuccess = () => {
        db.close();
        const draft = read.result.filter(record => record.kind === "draft" && record.document?.sheets?.[0]?.pitchDeck?.deckId === id)
          .sort((left, right) => right.updatedAt - left.updatedAt || right.localGen - left.localGen)[0];
        resolve(draft ? { document: draft.document, localGen: draft.localGen, updatedAt: draft.updatedAt,
          snapshot: draft.history?.snapshot instanceof Uint8Array ? Array.from(draft.history.snapshot) : [],
        } : null);
      };
    };
  }), deckId);
}

export async function verifyBinaryPersistence(page: Page, testInfo: TestInfo, name: string, expected: MindmapDocument) {
  const deckId = expected.sheets[0].pitchDeck!.deckId;
  const slides = (doc: MindmapDocument) => doc.sheets[0].pitchDeck!.slides;
  // Cached JSON alone can look correct while ID-keyed CRDT entities overwrite
  // one another. Require the actual persisted nonempty binary boundary too.
  await expect.poll(async () => {
    const draft = await readBinaryDraft(page, deckId);
    return { slides: draft ? slides(draft.document) : null, hasSnapshot: (draft?.snapshot.length ?? 0) > 0 };
  }).toEqual({ slides: slides(expected), hasSnapshot: true });
  const draft = await readBinaryDraft(page, deckId);
  if (!draft?.snapshot.length) throw new Error("Missing actual persisted Loro snapshot");
  const bytes = new Uint8Array(draft.snapshot);
  const reconstructed = LoroSyncAdapter.fromSnapshot(bytes).getDocument();
  expect(reconstructed, "Independently decoded binary preserves the entire saved document").toEqual(draft.document);
  expect(slides(reconstructed), "Every raw slide survives binary persistence in original order").toEqual(slides(expected));
  await writeFile(testInfo.outputPath(`${name}.loro.bin`), bytes);
  await writeFile(testInfo.outputPath(`${name}.json`), JSON.stringify({
    localGen: draft.localGen, updatedAt: draft.updatedAt, snapshotSha256: createHash("sha256").update(bytes).digest("hex"),
    document: reconstructed,
  }, null, 2));
}
