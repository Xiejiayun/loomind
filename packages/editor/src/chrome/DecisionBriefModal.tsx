import { useMemo, useState } from "react";
import { getPresentationTheme, inspectPitchExportReadiness, isDeliverableSnapshotCurrent, type DeliverableSnapshot } from "@loomind/core";
import { downloadBlob } from "../canvas/export-raster.js";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { SlideStage } from "../pitch/SlideStage.js";
import { useExportAction } from "../use-export-action.js";
import { createDecisionBriefDelivery } from "./decision-brief.js";
import { captureDecisionBriefSnapshot, type SavedDocumentRevisionResolver } from "./decision-brief-snapshot.js";
import { FileDialog } from "./FileDialog.js";
import { emitDecisionTaskEvent, type DecisionTaskEventSink } from "../decision-task-events.js";

export function DecisionBriefModal({ initialSnapshot, getSavedDocumentRevision, isDark, onClose, onDecisionTaskEvent }: {
  initialSnapshot: DeliverableSnapshot; isDark: boolean; onClose: () => void;
  getSavedDocumentRevision?: SavedDocumentRevisionResolver;
  onDecisionTaskEvent?: DecisionTaskEventSink;
}) {
  const liveDocument = useMindmapStore((state) => state.doc);
  const { locale, t } = useEditorI18n();
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const [tab, setTab] = useState<"memo" | "pitch">("memo");
  const [slideIndex, setSlideIndex] = useState(0);
  const [pptxConfirmed, setPptxConfirmed] = useState(false);
  const { status, runExport } = useExportAction();
  const current = useMemo(() => isDeliverableSnapshotCurrent(snapshot, liveDocument), [snapshot, liveDocument]);
  const delivery = useMemo(() => createDecisionBriefDelivery(snapshot, locale, isDark ? "dark" : "light"), [snapshot, locale, isDark]);
  const sheet = snapshot.document.sheets.find((candidate) => candidate.id === snapshot.sheetId)!;
  const sourceSheetExists = liveDocument.sheets.some((candidate) => candidate.id === snapshot.sheetId);
  const readiness = useMemo(() => inspectPitchExportReadiness(delivery.deck, sheet, snapshot.document.assets), [delivery.deck, sheet, snapshot.document.assets]);
  const theme = useMemo(() => getPresentationTheme(delivery.deck.theme.themeId, isDark ? "dark" : "light", delivery.deck.theme.brandAccent), [delivery.deck, isDark]);
  const slides = delivery.deck.slides.filter((slide) => !slide.hidden);
  const coverage = snapshot.evidence.coverage;
  const baseName = `${sheet.title.replace(/[\\/:*?"<>|]/g, "_") || "decision"}-${snapshot.fingerprint.slice(0, 10)}`;
  const buttonClass = "rounded-lg border border-[var(--lm-border-strong)] px-3 py-2 text-xs hover:bg-[var(--lm-bg-hover)] disabled:opacity-40";
  const exportDelivery = (format: "memo" | "pitch" | "backup", action: () => void | Promise<void>) => runExport(async () => {
    const started = performance.now();
    await action();
    if (sheet.sourceTask) emitDecisionTaskEvent(onDecisionTaskEvent, { type: "deliverable_completed",
      taskId: sheet.sourceTask.taskId, format, outcome: "completed", durationMs: Math.round(performance.now() - started) });
  });
  const refresh = () => {
    if (!sourceSheetExists) return;
    setSnapshot(captureDecisionBriefSnapshot(liveDocument, {
      sheetId: snapshot.sheetId,
      mapId: snapshot.mapId,
    }, getSavedDocumentRevision));
    setSlideIndex(0);
    setPptxConfirmed(false);
  };
  return <FileDialog title={t.decisionBrief.title} description={t.decisionBrief.description} isDark={isDark} onClose={onClose}>
    <div className="space-y-3" data-decision-snapshot={snapshot.fingerprint}>
      <p className="break-all text-[11px] text-[var(--lm-text-secondary)]">{snapshot.generatedAt} · {snapshot.fingerprint.slice(0, 16)}</p>
      {!current && <div role="status" className="rounded-lg border border-amber-500 p-3 text-xs">
        <p>{t.decisionBrief.changed}</p>
        <button type="button" className={`${buttonClass} mt-2`} disabled={status === "exporting" || !sourceSheetExists} onClick={refresh}>{t.decisionBrief.refresh}</button>
      </div>}
      <div className="rounded-lg bg-[var(--lm-bg-canvas)] p-3 text-xs">
        <p>{t.decisionBrief.coverage(coverage.cited, coverage.required, coverage.current, coverage.reviewed)}</p>
        <p className="mt-1 text-[var(--lm-text-secondary)]">{t.decisionBrief.gaps(coverage.stale, coverage.unbound, coverage.missing)}</p>
        <p className="mt-2 text-[11px] text-[var(--lm-text-secondary)]">{t.decisionBrief.coverageHelp}</p>
      </div>
      <div className="flex gap-2" role="group" aria-label={t.decisionBrief.preview}>
        <button type="button" className={buttonClass} aria-pressed={tab === "memo"} onClick={() => setTab("memo")}>Memo</button>
        <button type="button" className={buttonClass} aria-pressed={tab === "pitch"} onClick={() => setTab("pitch")}>Pitch</button>
      </div>
      {tab === "memo" ? <pre aria-label={t.decisionBrief.preview} className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-[var(--lm-border-subtle)] p-3 font-sans text-xs leading-relaxed">{delivery.memo}</pre> : <>
        {slides[slideIndex] && <div className="h-72"><SlideStage doc={snapshot.document} sheetId={snapshot.sheetId} slide={slides[slideIndex]} theme={theme} slideIndex={slideIndex} totalSlides={slides.length} locale={locale} mode="present" readOnly showEpistemicBadges /></div>}
        <div className="flex items-center justify-between text-xs">
          <button type="button" className={buttonClass} aria-label={t.decisionBrief.previous} disabled={slideIndex === 0} onClick={() => setSlideIndex((index) => index - 1)}>←</button>
          <span>{slides.length ? slideIndex + 1 : 0} / {slides.length}</span>
          <button type="button" className={buttonClass} aria-label={t.decisionBrief.next} disabled={slideIndex >= slides.length - 1} onClick={() => setSlideIndex((index) => index + 1)}>→</button>
        </div>
      </>}
      {readiness.hasWarnings && <label className="flex items-start gap-2 rounded-lg border border-amber-500/40 p-3 text-xs">
        <input type="checkbox" checked={pptxConfirmed} onChange={(event) => setPptxConfirmed(event.target.checked)} />
        <span>{t.decisionBrief.pitchWarning}</span>
      </label>}
      <div className="space-y-1 text-[11px] text-[var(--lm-text-secondary)]" aria-label={t.pitch.exportReadinessTitle}>
        {readiness.placeholderCount > 0 && <p>{t.pitch.exportReadinessPlaceholderItem(readiness.placeholderCount, readiness.placeholderSlideIds.length)}</p>}
        {(readiness.staleUpdatedSlideIds.length > 0 || readiness.staleDeletedSlideIds.length > 0) &&
          <p>{t.pitch.exportReadinessStaleItem(readiness.staleUpdatedSlideIds.length, readiness.staleDeletedSlideIds.length)}</p>}
        <p>{locale.startsWith("zh")
          ? `待复核证据涉及 ${readiness.evidenceReviewSlideIds.length} 页；外链图片 ${readiness.externalImageCount} 张。数字与日期需人工核对；溢出文字和完整引文请检查备注。导出布局可能变化，请在演示软件中检查分页、字体和图片。`
          : `${readiness.evidenceReviewSlideIds.length} slide(s) need evidence review; ${readiness.externalImageCount} external image(s). Check numbers and dates manually, and inspect notes for overflow and full quotations. Export layout can vary: check pagination, fonts and images in your presentation app.`}</p>
      </div>
      <fieldset disabled={status === "exporting"} className="flex flex-wrap gap-2" aria-label={t.decisionBrief.export}>
        <button type="button" className={buttonClass} onClick={() => void exportDelivery("memo", () => downloadBlob(new Blob([delivery.memo], { type: "text/markdown;charset=utf-8" }), `${baseName}-Memo.md`))}>Memo (.md)</button>
        <button type="button" className={buttonClass} disabled={(readiness.hasWarnings && !pptxConfirmed) || !slides.length} onClick={() => void exportDelivery("pitch", async () => {
          const { exportPitchV2ToPptx } = await import("../pitch/pptx-export.js");
          await exportPitchV2ToPptx(snapshot.document, delivery.deck, `${baseName}-Pitch.pptx`, { sheetId: snapshot.sheetId, locale, appearance: isDark ? "dark" : "light", sourceSnapshot: delivery.sourceSnapshot });
        })}>Pitch (.pptx)</button>
        <button type="button" className={buttonClass} onClick={() => void exportDelivery("backup", () => downloadBlob(new Blob([JSON.stringify(snapshot.document)], { type: "application/json" }), `${baseName}.loomind.json`))}>{t.exportModal.backupLabel}</button>
      </fieldset>
      <p className="text-[11px] text-[var(--lm-text-secondary)]">{t.decisionBrief.privateNote}</p>
      {status === "exporting" && <p role="status" className="text-xs">{t.exportModal.exporting}</p>}
      {status === "success" && <p role="status" className="text-xs">{t.exportModal.downloadStarted}</p>}
      {status === "error" && <p role="alert" className="text-xs text-red-600">{t.exportModal.exportError}</p>}
    </div>
  </FileDialog>;
}
