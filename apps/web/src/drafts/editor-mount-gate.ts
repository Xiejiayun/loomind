import type { InitialAiPayload } from "@mindmap/editor";

export function shouldMountEditableEditor({
  hasInitial,
  hasEditorAdapter,
  consumedInitialRequest,
  initialPayload,
  workspaceReady,
  localOnly,
}: {
  hasInitial: boolean;
  hasEditorAdapter: boolean;
  consumedInitialRequest: boolean;
  initialPayload?: InitialAiPayload;
  workspaceReady: boolean;
  localOnly?: boolean;
}): boolean {
  if (!hasInitial || !hasEditorAdapter) return false;
  if (!consumedInitialRequest && initialPayload && !workspaceReady) {
    // Non-sourceTask prompts on a brand-new local seed map do not require D1 row existence
    // before `/api/ai/stream` starts; mount immediately once the local adapter is shown while
    // initial `PUT /api/mindmaps/:id` finishes in the background. `sourceTask` prompts require
    // `authorizeSourceTask` (`mindmapPermission`) on the server and wait for `workspaceReady`.
    return Boolean(localOnly && !initialPayload.sourceTask);
  }
  return true;
}
