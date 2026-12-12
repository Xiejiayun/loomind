import { createDeliverableSnapshot, type DeliverableSnapshot, type DeliverableSnapshotOptions, type MindmapDocument } from "@loomind/core";

export type SavedDocumentRevisionResolver = (document: MindmapDocument) => number | undefined;

/** Every opening and refresh resolves the saved revision against the exact captured document. */
export function captureDecisionBriefSnapshot(
  document: MindmapDocument,
  options: Omit<DeliverableSnapshotOptions, "cloudRevision">,
  getSavedDocumentRevision?: SavedDocumentRevisionResolver,
): DeliverableSnapshot {
  return createDeliverableSnapshot(document, { ...options, cloudRevision: getSavedDocumentRevision?.(document) });
}
