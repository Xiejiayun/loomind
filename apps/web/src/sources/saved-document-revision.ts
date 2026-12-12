import { documentDigest, type MindmapDocument } from "@mindmap/core";
import type { WorkspaceStorage } from "../drafts/workspace.js";

type CloudStorage = Pick<WorkspaceStorage, "readCloud" | "writeCloud">;

/** Local to one owner/map. Only authoritative reads and successful writes confirm content. */
export function createSavedDocumentRevisionTracker(owner: string, mapId: string) {
  let confirmed: { digest: string; revision: number } | undefined;
  let generation = 0;
  const remember = (digest: string, revision: number) => {
    if (!Number.isSafeInteger(revision) || revision < 1 || (confirmed && revision <= confirmed.revision)) return;
    confirmed = { digest, revision };
  };
  return {
    confirm(document: MindmapDocument, revision: number) {
      remember(documentDigest(document), revision);
    },
    getRevision(document: MindmapDocument): number | undefined {
      return confirmed && confirmed.digest === documentDigest(document) ? confirmed.revision : undefined;
    },
    clear() {
      generation++;
      confirmed = undefined;
    },
    trackStorage(storage: CloudStorage): CloudStorage {
      const currentGeneration = generation;
      const isCurrent = (requestOwner: string, requestId: string) =>
        generation === currentGeneration && requestOwner === owner && requestId === mapId;
      return {
        async readCloud(...args) {
          const remote = await storage.readCloud(...args);
          // A conditional response can carry a reused local reference; it does not
          // establish a new content/revision pair. Keep the last authoritative read.
          if (isCurrent(args[0], args[1]) && remote.document && !remote.notModified) {
            remember(documentDigest(remote.document), remote.revision);
          }
          return remote;
        },
        async writeCloud(...args) {
          // Capture before awaiting: later edits or a late ACK must not relabel
          // the live document with the revision of an earlier submission.
          const digest = isCurrent(args[0], args[1]) ? documentDigest(args[3]) : undefined;
          const revision = await storage.writeCloud(...args);
          if (digest && isCurrent(args[0], args[1])) remember(digest, revision);
          return revision;
        },
      };
    },
  };
}
