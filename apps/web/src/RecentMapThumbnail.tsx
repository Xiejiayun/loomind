import { Suspense, useEffect, useRef, useState } from "react";
import { lazyWithChunkRecovery } from "./chunk-recovery.js";
import { CloudError, readViewSnapshot } from "./drafts/cloud.js";
import { recoverLegacyBranches } from "./drafts/legacy-branches.js";
import type { LocalDraft, MindmapSummary } from "./drafts/shared.js";
import { useI18n } from "./i18n.js";
import { loadMapState, putSyncedCas, selectMapDraft, type LoadedMapState } from "./persistence.js";
import { thumbnailKey } from "./thumbnail-cache.js";
import type { UiTheme } from "./ui.js";

const MapThumbnail = lazyWithChunkRecovery(() =>
  import("./MapThumbnail.js").then(({ MapThumbnail }) => ({ default: MapThumbnail })),
);

interface PreviewDocument { draft: LocalDraft; cacheKey: string }

function localPreview(owner: string, id: string, state: LoadedMapState): PreviewDocument | null {
  const selected = selectMapDraft(state);
  if (!selected) return null;
  const { draft, history, source } = selected;
  // Use the stored generation/fingerprint, including the legacy receipt when applicable.
  // A synced revision identifies immutable content without hashing the document again.
  const version = draft.document === state.synced?.document
    ? ["synced", draft.revision]
    : ["local", source?.sourceKey, source?.sourceFingerprint, Boolean(history)];
  return { draft: draft.dirty && !history ? { ...draft, document: recoverLegacyBranches(draft.document) } : draft,
    cacheKey: thumbnailKey(owner, id, version) };
}

export function RecentMapThumbnail({ owner, map, appearance, bootstrapPending }: {
  owner: string; map: MindmapSummary; appearance: UiTheme; bootstrapPending: boolean;
}) {
  const { t } = useI18n();
  const hostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === "undefined");
  const { id, revision, updatedAt, localOnly, access, workspaceId } = map;
  const scope = JSON.stringify([owner, id, revision, updatedAt, localOnly, access, workspaceId]);
  const [state, setState] = useState<{ scope: string; preview: PreviewDocument | null }>();
  const preview = state?.scope === scope ? state.preview : undefined;

  useEffect(() => {
    if (visible) return;
    const element = hostRef.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { root: element.closest(".lm-main-area"), rootMargin: "240px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [visible]);

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    setState(undefined);
    const show = (preview: PreviewDocument | null) => setState({ scope, preview });
    void (async () => {
      const local = await loadMapState(owner, id).then((state) => localPreview(owner, id, state)).catch(() => null);
      if (signal.aborted) return;
      const pending = local?.draft.dirty && access !== "viewer" ? local : null;
      if (access === "owner" && (localOnly || pending)) {
        show(local);
        return;
      }
      const cached = local?.draft.dirty ? null : local;
      if (access === "owner" && cached) {
        show(cached);
        if (bootstrapPending || (typeof revision === "number" && revision > 0 && cached.draft.revision === revision)) {
          return;
        }
      }
      try {
        const remote = await readViewSnapshot(id, { owner }, cached?.draft.revision ?? 0, signal);
        if (signal.aborted) return;
        if (!remote) { show(pending ?? cached ?? null); return; }
        const { current } = await putSyncedCas(owner, id, { ...remote, workspaceId, access }).catch(() => ({ current: remote }));
        if (!signal.aborted) show(pending ?? { draft: { ...current, dirty: false },
          cacheKey: thumbnailKey(owner, id, ["synced", current.revision]) });
      } catch (reason) {
        const denied = reason instanceof CloudError && [401, 403, 404].includes(reason.status);
        if (!signal.aborted) show(access === "owner" && !denied && cached ? cached : null);
      }
    })();
    return () => controller.abort();
  }, [visible, owner, id, revision, updatedAt, localOnly, access, workspaceId, scope, bootstrapPending]);

  const placeholder = (
    <span className="lm-thumb-status">{preview === null ? t.home.previewUnavailable : t.home.loadingPreview}</span>
  );
  if (!visible) return <div ref={hostRef} className="lm-thumb-observer">{placeholder}</div>;
  if (!preview) return placeholder;

  return (
    <Suspense fallback={placeholder}>
      <MapThumbnail doc={preview.draft.document} cacheKey={preview.cacheKey} appearance={appearance} />
    </Suspense>
  );
}
