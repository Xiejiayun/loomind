import { useEffect, useState } from "react";
import type { MindmapDocument } from "@mindmap/core/model";
import { CloudError, readViewSnapshot } from "./drafts/cloud.js";
import { recoverLegacyBranches } from "./drafts/legacy-branches.js";
import type { LocalDraft, MindmapSummary } from "./drafts/shared.js";
import { MapThumbnail } from "./MapThumbnail.js";
import { loadMapState, putSyncedCas, selectMapDraft, type LoadedMapState } from "./persistence.js";
import type { UiTheme } from "./ui.js";

function localPreview(state: LoadedMapState): LocalDraft | null {
  const selected = selectMapDraft(state);
  if (!selected) return null;
  const { draft, history } = selected;
  return draft.dirty && !history ? { ...draft, document: recoverLegacyBranches(draft.document) } : draft;
}

export function RecentMapThumbnail({ owner, map, appearance }: { owner: string; map: MindmapSummary; appearance: UiTheme }) {
  const { id, updatedAt, localOnly, access, workspaceId } = map;
  const [doc, setDoc] = useState<MindmapDocument | null>();

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setDoc(undefined);
    void (async () => {
      const local = await loadMapState(owner, id).then(localPreview).catch(() => null);
      if (signal.aborted) return;
      const pending = local?.dirty && access !== "viewer" ? local.document : null;
      if (access === "owner" && (localOnly || pending)) {
        setDoc(local?.document ?? null);
        return;
      }
      const cached = local?.dirty ? null : local;
      if (access === "owner" && cached) setDoc(cached.document);
      try {
        const remote = await readViewSnapshot(id, { owner }, cached?.revision ?? 0, signal);
        if (signal.aborted) return;
        if (!remote) { setDoc(pending ?? cached?.document ?? null); return; }
        const { current } = await putSyncedCas(owner, id, { ...remote, workspaceId, access }).catch(() => ({ current: remote }));
        if (!signal.aborted) setDoc(pending ?? current.document);
      } catch (reason) {
        const denied = reason instanceof CloudError && [401, 403, 404].includes(reason.status);
        if (!signal.aborted) setDoc(access === "owner" && !denied && cached ? cached.document : null);
      }
    })();
    return () => controller.abort();
  }, [owner, id, updatedAt, localOnly, access, workspaceId]);

  return <MapThumbnail doc={doc} appearance={appearance} />;
}
