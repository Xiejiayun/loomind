import React, { useMemo, useState } from "react";
import {
  compileMindmapToBrief,
  exportToMarkdown,
  exportToOpml,
  exportToXMind,
  getExportFidelityReport,
  inspectPitchExportReadiness,
  type ExportFormat,
  type MindmapLayoutResult,
  type PitchExportReadinessSummary,
  type TextMeasurer,
} from "@loomind/core";
import {
  downloadBlob,
  exportToPngFile,
  exportToSvgFile,
  exportToVectorPdf,
} from "../canvas/export-raster.js";
import type { PdfFontCache } from "../canvas/pdf-fonts.js";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { resolveActivePitchDeck } from "../pitch/compiler.js";
import { useExportAction } from "../use-export-action.js";
import { FileDialog } from "./FileDialog.js";

export const ExportModal: React.FC<{ layout: MindmapLayoutResult; artworkStatus?: React.ReactNode; measurer: TextMeasurer; isDark?: boolean; onClose: () => void }> = ({ layout, artworkStatus, measurer, isDark = false, onClose }) => {
  const doc = useMindmapStore((state) => state.doc);
  const { locale, t } = useEditorI18n();
  const { status, imageTooLarge, format, runExport } = useExportAction();
  const pdfFonts = React.useRef<PdfFontCache>({});
  const [previewFormat, setPreviewFormat] = useState<ExportFormat>("pdf");
  const [pptxWarning, setPptxWarning] = useState<PitchExportReadinessSummary | null>(null);
  const [pngScaleNotice, setPngScaleNotice] = useState<{ actual: string; requested: number } | null>(null);

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const baseName = sheet.title.replace(/[\\/:*?"<>|]/g, "_") || "mindmap";
  const fidelity = useMemo(() => getExportFidelityReport(doc, previewFormat, locale), [doc, previewFormat, locale]);

  const performPptxExport = () =>
    void runExport(async () => {
      const { exportPitchToPptx } = await import("../pitch/pptx-export.js");
      await exportPitchToPptx(doc, `${baseName}.pptx`, {
        sheetId: sheet.id,
        locale,
        appearance: isDark ? "dark" : "light",
      });
    });

  const handlePptxExportClick = () => {
    const activeDeck = resolveActivePitchDeck(doc, {
      sheetId: sheet.id,
      locale,
      appearance: isDark ? "dark" : "light",
    });
    const readiness = inspectPitchExportReadiness(activeDeck, sheet);
    if (readiness.hasWarnings) {
      setPptxWarning(readiness);
      return;
    }
    performPptxExport();
  };

  return (
    <FileDialog title={t.exportModal.title} description={t.exportModal.desc} isDark={isDark} onClose={onClose}>
      {artworkStatus}
      <div className="mb-2 text-[11px] font-semibold text-[var(--lm-text-secondary)]">{t.exportModal.exportHeading}</div>
      <fieldset disabled={status === "exporting"} aria-label={t.exportModal.exportHeading} className="grid grid-cols-2 gap-2.5 text-xs max-sm:grid-cols-1">
        <ExportBtn
          badge="JSON"
          badgeClass={isDark ? "bg-indigo-500/15 text-indigo-300" : "bg-indigo-50 text-indigo-600"}
          label={t.exportModal.backupLabel}
          desc={t.exportModal.backupDesc}
          onPreview={() => setPreviewFormat("json")}
          onClick={() => void runExport(() => downloadBlob(new Blob([JSON.stringify(doc)], { type: "application/json" }), `${baseName}.loomind.json`))}
        />
        <ExportBtn
          badge="XMIND"
          badgeClass={isDark ? "bg-red-500/15 text-red-300" : "bg-red-50 text-red-600"}
          label={t.exportModal.xmindLabel}
          desc={t.exportModal.xmindDesc}
          onPreview={() => setPreviewFormat("xmind")}
          onClick={() => void runExport(() => {
            const bytes = exportToXMind(doc);
            downloadBlob(new Blob([bytes.buffer as ArrayBuffer], { type: "application/zip" }), `${baseName}.xmind`);
          })}
        />
        <ExportBtn
          badge="PDF"
          disabled={!!artworkStatus}
          badgeClass={isDark ? "bg-rose-500/15 text-rose-300" : "bg-rose-50 text-rose-600"}
          label={status === "exporting" && format === "pdf" ? t.exportModal.pdfExporting : t.exportModal.pdfLabel}
          desc={t.exportModal.pdfDesc}
          onPreview={() => setPreviewFormat("pdf")}
          onClick={() => void runExport(() => exportToVectorPdf(doc, layout, `${baseName}.pdf`, measurer, pdfFonts.current), "pdf")}
        />
        <ExportBtn
          badge="PNG 1×"
          disabled={!!artworkStatus}
          badgeClass={isDark ? "bg-sky-500/15 text-sky-300" : "bg-sky-50 text-sky-600"}
          label={t.exportModal.png1xLabel}
          desc={t.exportModal.png1xDesc}
          onPreview={() => setPreviewFormat("png")}
          onClick={() => {
            setPngScaleNotice(null);
            void runExport(async () => {
              const res = await exportToPngFile(doc, layout, { measurer, scale: 1, allowScaleFallback: true, filename: `${baseName}@1x.png` });
              if (res?.autoScaled) setPngScaleNotice({ actual: String(res.appliedScale), requested: 1 });
            });
          }}
        />
        <ExportBtn
          badge="PNG 2×"
          disabled={!!artworkStatus}
          badgeClass={isDark ? "bg-sky-500/15 text-sky-300" : "bg-sky-50 text-sky-600"}
          label={t.exportModal.png2xLabel}
          desc={t.exportModal.png2xDesc}
          onPreview={() => setPreviewFormat("png")}
          onClick={() => {
            setPngScaleNotice(null);
            void runExport(async () => {
              const res = await exportToPngFile(doc, layout, {
                measurer, scale: 2, allowScaleFallback: true, minFallbackScale: 1, filename: `${baseName}@2x.png`,
              });
              if (res?.autoScaled) setPngScaleNotice({ actual: String(res.appliedScale), requested: 2 });
            });
          }}
        />
        <ExportBtn
          badge="PNG 3×"
          disabled={!!artworkStatus}
          badgeClass={isDark ? "bg-cyan-500/15 text-cyan-300" : "bg-cyan-50 text-cyan-700"}
          label={t.exportModal.png3xLabel}
          desc={t.exportModal.png3xDesc}
          onPreview={() => setPreviewFormat("png")}
          onClick={() => {
            setPngScaleNotice(null);
            void runExport(async () => {
              const res = await exportToPngFile(doc, layout, {
                measurer,
                scale: 3,
                transparentBg: true,
                allowScaleFallback: true,
                filename: `${baseName}@3x-transparent.png`,
              });
              if (res?.autoScaled) setPngScaleNotice({ actual: String(res.appliedScale), requested: 3 });
            });
          }}
        />
        <ExportBtn
          badge="SVG"
          disabled={!!artworkStatus}
          badgeClass={isDark ? "bg-amber-500/15 text-amber-300" : "bg-amber-50 text-amber-700"}
          label={t.exportModal.svgLabel}
          desc={t.exportModal.svgDesc}
          onPreview={() => setPreviewFormat("svg")}
          onClick={() => void runExport(() => exportToSvgFile(doc, layout, `${baseName}.svg`, false, measurer))}
        />
        <ExportBtn
          badge="PPTX"
          disabled={!!artworkStatus}
          badgeClass={isDark ? "bg-orange-500/15 text-orange-300" : "bg-orange-50 text-orange-600"}
          label={t.exportModal.pptxLabel}
          desc={t.exportModal.pptxDesc}
          onPreview={() => setPreviewFormat("pptx")}
          onClick={handlePptxExportClick}
        />
        <ExportBtn
          badge="MD"
          badgeClass={isDark ? "bg-white/[0.08] text-[#d5d9e2]" : "bg-slate-100 text-slate-700"}
          label={t.exportModal.mdLabel}
          desc={t.exportModal.mdDesc}
          onPreview={() => setPreviewFormat("markdown")}
          onClick={() => void runExport(() => {
            const md = exportToMarkdown(doc);
            downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${baseName}.md`);
          })}
        />
        <ExportBtn
          badge="OPML"
          badgeClass={isDark ? "bg-emerald-500/15 text-emerald-300" : "bg-emerald-50 text-emerald-700"}
          label={t.exportModal.opmlLabel}
          desc={t.exportModal.opmlDesc}
          onPreview={() => setPreviewFormat("opml")}
          onClick={() => void runExport(() => {
            const opml = exportToOpml(doc);
            downloadBlob(new Blob([opml], { type: "text/xml;charset=utf-8" }), `${baseName}.opml`);
          })}
        />
      </fieldset>
      <div className="mt-3">
        <div className="mb-1.5 text-[11px] font-semibold text-[var(--lm-text-secondary)]">
          {t.exportModal.deliverablesHeading}
        </div>
        <div className="grid grid-cols-3 gap-2 text-xs max-sm:grid-cols-1">
          <button
            type="button"
            disabled={status === "exporting"}
            onClick={() => void runExport(() => {
              const md = compileMindmapToBrief(doc, "prd", locale);
              downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${baseName}-PRD.md`);
            })}
            className="rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2.5 py-2 text-left transition hover:border-[var(--lm-accent-border)] hover:bg-[var(--lm-bg-hover)]"
          >
            <div className="font-semibold text-[var(--lm-text-primary)]">{t.exportModal.prdBriefLabel}</div>
            <div className="text-[10px] text-[var(--lm-text-secondary)]">.md</div>
          </button>
          <button
            type="button"
            disabled={status === "exporting"}
            onClick={() => void runExport(() => {
              const md = compileMindmapToBrief(doc, "decision-memo", locale);
              downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${baseName}-Decision-Memo.md`);
            })}
            className="rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2.5 py-2 text-left transition hover:border-[var(--lm-accent-border)] hover:bg-[var(--lm-bg-hover)]"
          >
            <div className="font-semibold text-[var(--lm-text-primary)]">{t.exportModal.decisionMemoLabel}</div>
            <div className="text-[10px] text-[var(--lm-text-secondary)]">.md</div>
          </button>
          <button
            type="button"
            disabled={status === "exporting"}
            onClick={() => void runExport(() => {
              const md = compileMindmapToBrief(doc, "meeting-minutes", locale);
              downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${baseName}-Minutes.md`);
            })}
            className="rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2.5 py-2 text-left transition hover:border-[var(--lm-accent-border)] hover:bg-[var(--lm-bg-hover)]"
          >
            <div className="font-semibold text-[var(--lm-text-primary)]">{t.exportModal.meetingMinutesLabel}</div>
            <div className="text-[10px] text-[var(--lm-text-secondary)]">.md</div>
          </button>
        </div>
      </div>
      <div
        key={previewFormat}
        role="region"
        tabIndex={0}
        aria-label={t.fidelity.heading}
        data-export-fidelity={previewFormat}
        className="mt-3 h-[clamp(6rem,20dvh,8rem)] overflow-y-auto rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] p-2.5 text-[11px]"
      >
        <div className="mb-1 flex items-center justify-between font-semibold text-[var(--lm-text-primary)]">
          <span>{t.fidelity.heading} · {previewFormat.toUpperCase()}</span>
          <span className={fidelity.lossless ? "text-emerald-500" : "text-amber-500"}>
            {fidelity.lossless ? t.fidelity.full : t.fidelity.degraded}
          </span>
        </div>
        {fidelity.items.length === 0 ? (
          <p className="text-[var(--lm-text-secondary)]">{t.fidelity.lossless}</p>
        ) : (
          <ul className="space-y-1 text-[var(--lm-text-secondary)]">
            {fidelity.items.map((item) => (
              <li key={item.feature} className="flex items-start gap-1.5">
                <span
                  className={`mt-0.5 shrink-0 rounded px-1 py-px text-[9.5px] font-semibold ${
                    item.level === "full"
                      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                      : item.level === "degraded"
                        ? "bg-amber-500/15 text-amber-600 dark:text-amber-300"
                        : "bg-slate-500/15 text-slate-600 dark:text-slate-300"
                  }`}
                >
                  {item.level === "full" ? t.fidelity.full : item.level === "degraded" ? t.fidelity.degraded : t.fidelity.omitted}
                </span>
                <span>
                  <strong className="font-medium text-[var(--lm-text-primary)]">{item.feature}</strong> ({item.count}) — {item.note}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
      {pptxWarning && !artworkStatus && (
        <div
          role="alertdialog"
          aria-label={t.pitch.exportReadinessTitle}
          className="mt-3 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs"
        >
          <div className="font-semibold text-amber-700 dark:text-amber-300">
            {t.pitch.exportReadinessTitle}
          </div>
          {pptxWarning.placeholderCount > 0 && (
            <p className="mt-1 text-[var(--lm-text-secondary)]">
              {t.pitch.exportReadinessPlaceholderItem(
                pptxWarning.placeholderCount,
                pptxWarning.placeholderSlideIds.length,
              )}
            </p>
          )}
          {(pptxWarning.staleUpdatedSlideIds.length > 0 ||
            pptxWarning.staleDeletedSlideIds.length > 0) && (
            <p className="mt-1 text-[var(--lm-text-secondary)]">
              {t.pitch.exportReadinessStaleItem(
                pptxWarning.staleUpdatedSlideIds.length,
                pptxWarning.staleDeletedSlideIds.length,
              )}
            </p>
          )}
          <p className="mt-1 text-[11px] text-[var(--lm-text-secondary)]">{t.pitch.exportReadinessNote}</p>
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPptxWarning(null)}
              className="rounded-lg border border-[var(--lm-border-subtle)] px-2.5 py-1 font-medium text-[var(--lm-text-primary)] hover:bg-[var(--lm-bg-hover)]"
            >
              {t.pitch.exportReadinessCancel}
            </button>
            <button
              type="button"
              onClick={() => {
                setPptxWarning(null);
                performPptxExport();
              }}
              className="rounded-lg bg-amber-600 px-2.5 py-1 font-semibold text-white hover:bg-amber-500"
            >
              {t.pitch.exportReadinessConfirm}
            </button>
          </div>
        </div>
      )}
      {status === "exporting" && <p role="status" className="mt-3 text-sm text-[var(--lm-text-secondary)]">{t.exportModal.exporting}</p>}
      {status === "success" && (
        <p role="status" className="mt-3 text-sm text-[var(--lm-text-secondary)]">
          {pngScaleNotice
            ? t.exportModal.pngAutoScaledNotice(pngScaleNotice.actual, pngScaleNotice.requested)
            : t.exportModal.downloadStarted}
        </p>
      )}
      {status === "error" && <p role="alert" className={`mt-3 text-sm ${isDark ? "text-red-400" : "text-red-700"}`}>{imageTooLarge ? t.exportModal.imageTooLarge : format === "pdf" ? t.exportModal.pdfError : t.exportModal.exportError}</p>}
    </FileDialog>
  );
};

const ExportBtn: React.FC<{
  badge: string;
  badgeClass: string;
  label: string;
  desc: string;
  disabled?: boolean;
  onPreview?: () => void;
  onClick: () => void;
}> = ({ badge, badgeClass, label, desc, disabled, onPreview, onClick }) => (
  <button
    type="button"
    disabled={disabled}
    onMouseEnter={onPreview}
    onFocus={onPreview}
    onClick={onClick}
    className="flex items-center gap-3 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-3 py-2.5 text-left transition hover:border-[var(--lm-accent-border)] hover:bg-[var(--lm-bg-hover)] hover:shadow-xs disabled:cursor-wait disabled:opacity-50"
  >
    <span className={`flex h-9 w-12 shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-bold ${badgeClass}`}>
      {badge}
    </span>
    <div className="min-w-0">
      <div className="font-semibold text-[var(--lm-text-primary)]">{label}</div>
      <div className="mt-0.5 truncate text-[10px] text-[var(--lm-text-secondary)]">{desc}</div>
    </div>
  </button>
);
