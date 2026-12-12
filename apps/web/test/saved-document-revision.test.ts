import { createDocument, createRichText, createSheet, createTopic, type MindmapDocument } from "@mindmap/core";
import { describe, expect, it, vi } from "vitest";
import type { CloudDraft } from "../src/drafts/shared.js";
import type { WorkspaceStorage } from "../src/drafts/workspace.js";
import { createSavedDocumentRevisionTracker } from "../src/sources/saved-document-revision.js";
import { captureDecisionBriefSnapshot } from "../../../packages/editor/src/chrome/decision-brief-snapshot.js";

const document = (title = "Saved decision") => createDocument([
  createSheet("sheet", "Decision", createTopic("root", title)),
]);
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function storage(overrides: Partial<Pick<WorkspaceStorage, "readCloud" | "writeCloud">> = {}) {
  return {
    readCloud: vi.fn(async (): Promise<CloudDraft> => ({ document: null, revision: 0 })),
    writeCloud: vi.fn(async () => 1),
    ...overrides,
  };
}

describe("saved document revision tracking", () => {
  it("captures a confirmed read on creation and removes the revision when refreshing unsaved edits", async () => {
    const saved = document();
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    const cloud = tracker.trackStorage(storage({ readCloud: async () => ({ document: saved, revision: 7 }) }));
    await cloud.readCloud("owner", "map");
    const first = captureDecisionBriefSnapshot(saved, { mapId: "map" }, tracker.getRevision);
    expect(first.cloudRevision).toBe(7);
    saved.sheets[0].rootTopic.title = createRichText("Unsaved edit");
    const refreshed = captureDecisionBriefSnapshot(saved, { mapId: first.mapId, sheetId: first.sheetId }, tracker.getRevision);
    expect(refreshed.cloudRevision).toBeUndefined();
    expect(first.cloudRevision).toBe(7);
    expect(tracker.getRevision(first.document)).toBe(7);
  });

  it("records a successful save for opening and refreshing, without assigning it to later edits", async () => {
    const submitted = document();
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    const reply = deferred<number>();
    const cloud = tracker.trackStorage(storage({ writeCloud: () => reply.promise }));
    const unsaved = captureDecisionBriefSnapshot(submitted, { mapId: "map" }, tracker.getRevision);
    const pending = cloud.writeCloud("owner", "map", 6, submitted);
    expect(tracker.getRevision(submitted)).toBeUndefined();
    submitted.sheets[0].rootTopic.title = createRichText("Edited while saving");
    reply.resolve(7);
    await pending;
    expect(captureDecisionBriefSnapshot(submitted, {}, tracker.getRevision).cloudRevision).toBeUndefined();
    expect(captureDecisionBriefSnapshot(unsaved.document, {}, tracker.getRevision).cloudRevision).toBe(7);
    const refreshed = captureDecisionBriefSnapshot(unsaved.document, { mapId: unsaved.mapId, sheetId: unsaved.sheetId }, tracker.getRevision);
    expect(refreshed.cloudRevision).toBe(7);
    expect(unsaved.cloudRevision).toBeUndefined();
  });

  it("does not confirm a failed save or discard the last confirmed version", async () => {
    const saved = document();
    const changed = document("Unsaved change");
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    tracker.confirm(saved, 7);
    const failure = new Error("save failed");
    const cloud = tracker.trackStorage(storage({ writeCloud: async () => { throw failure; } }));
    await expect(cloud.writeCloud("owner", "map", 7, changed)).rejects.toBe(failure);
    expect(tracker.getRevision(changed)).toBeUndefined();
    expect(tracker.getRevision(saved)).toBe(7);
  });

  it("ignores conditional cached references, even after their local content changes", async () => {
    const saved = document();
    const original = structuredClone(saved);
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    tracker.confirm(saved, 7);
    saved.sheets[0].rootTopic.title = createRichText("Local mutation");
    const cloud = tracker.trackStorage(storage({ readCloud: async () => ({ document: saved, revision: 7, notModified: true }) }));
    await cloud.readCloud("owner", "map", true);
    expect(tracker.getRevision(saved)).toBeUndefined();
    expect(tracker.getRevision(original)).toBe(7);
    tracker.clear();
    await tracker.trackStorage(storage({ readCloud: async () => ({ document: original, revision: 7, notModified: true }) })).readCloud("owner", "map");
    expect(tracker.getRevision(original)).toBeUndefined();
  });

  it("does not let a late save acknowledgment overwrite a newer authoritative read", async () => {
    const old = document();
    const newest = document("New cloud content");
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    const reply = deferred<number>();
    const cloud = tracker.trackStorage(storage({
      writeCloud: () => reply.promise,
      readCloud: async () => ({ document: newest, revision: 9 }),
    }));
    const pending = cloud.writeCloud("owner", "map", 6, old);
    await cloud.readCloud("owner", "map");
    reply.resolve(7);
    await pending;
    expect(tracker.getRevision(newest)).toBe(9);
    expect(tracker.getRevision(old)).toBeUndefined();
    tracker.confirm(old, 9);
    expect(tracker.getRevision(newest)).toBe(9);
  });

  it("invalidates in-flight reads and writes at cleanup, then allows a fresh workspace lifecycle", async () => {
    const saved = document();
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    const read = deferred<CloudDraft>();
    const write = deferred<number>();
    const cloud = tracker.trackStorage(storage({ readCloud: () => read.promise, writeCloud: () => write.promise }));
    const pendingRead = cloud.readCloud("owner", "map");
    const pendingWrite = cloud.writeCloud("owner", "map", 6, saved);
    tracker.clear();
    read.resolve({ document: saved, revision: 7 });
    write.resolve(8);
    await Promise.all([pendingRead, pendingWrite]);
    expect(tracker.getRevision(saved)).toBeUndefined();
    const fresh = tracker.trackStorage(storage({ readCloud: async () => ({ document: saved, revision: 9 }) }));
    await fresh.readCloud("owner", "map");
    expect(tracker.getRevision(saved)).toBe(9);
  });

  it.each([["other-owner", "map"], ["owner", "other-map"]])("does not attach a revision from %s / %s", async (owner, mapId) => {
    const saved = document();
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    const cloud = tracker.trackStorage(storage({ readCloud: async () => ({ document: saved, revision: 7 }), writeCloud: async () => 8 }));
    await cloud.readCloud(owner, mapId);
    await cloud.writeCloud(owner, mapId, 7, saved);
    expect(tracker.getRevision(saved)).toBeUndefined();
  });

  it("matches a private viewer's fetched snapshot and omits the revision after local view changes", () => {
    const saved = document();
    saved.sheets.push(createSheet("second", "Other", createTopic("second-root", "Other decision")));
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    tracker.confirm(saved, 7);
    expect(captureDecisionBriefSnapshot(saved, { mapId: "map" }, tracker.getRevision).cloudRevision).toBe(7);
    const switched = { ...saved, activeSheetId: "second" };
    expect(captureDecisionBriefSnapshot(switched, { mapId: "map" }, tracker.getRevision).cloudRevision).toBeUndefined();
    const collapsed: MindmapDocument = structuredClone(saved);
    collapsed.sheets[0].rootTopic.collapsed = true;
    expect(tracker.getRevision(collapsed)).toBeUndefined();
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN])("ignores invalid revision %s", (revision) => {
    const saved = document();
    const tracker = createSavedDocumentRevisionTracker("owner", "map");
    tracker.confirm(saved, revision);
    expect(tracker.getRevision(saved)).toBeUndefined();
  });
});
