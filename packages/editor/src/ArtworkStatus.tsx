import { getSkeleton, type MindmapThemeConfig } from "@loomind/core";
import { useEditorI18n } from "./i18n.js";
import { useIllustrationLibrary } from "./illustration-source.js";

export function showsIllustrations(theme: MindmapThemeConfig) {
  return Boolean(getSkeleton(theme.skeletonId).illustrations && theme.showIllustrations !== false);
}

export function useArtworkStatus(enabled: boolean) {
  const state = useIllustrationLibrary(enabled);
  const { t } = useEditorI18n();
  if (!state) return null;
  if (!state.failed) return <div role="status" className="m-auto p-3 text-sm">{t.format.studio.artwork}…</div>;
  return <div role="alert" className="m-auto flex items-center justify-center gap-3 px-3 py-2 text-sm">
    <p>{t.format.studio.artError}</p>
    <button type="button" className="min-h-11 shrink-0 rounded-lg border px-3 py-2" onClick={state.retry}>
      {t.errorBoundary.retry}
    </button>
  </div>;
}
