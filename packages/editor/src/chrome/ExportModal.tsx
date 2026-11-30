import React from "react";
import {
  exportToMarkdown,
  exportToOpml,
  exportToXMind,
  type MindmapLayoutResult,
} from "@loomind/core";
import {
  downloadBlob,
  exportToPngFile,
  exportToSvgFile,
  exportToVectorPdf,
} from "../canvas/export-raster.js";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { exportPitchToPptx } from "../pitch/pptx-export.js";
import { useExportAction } from "../use-export-action.js";
import { FileDialog } from "./FileDialog.js";

export const ExportModal: React.FC<{ layout: MindmapLayoutResult; onClose: () => void }> = ({ layout, onClose }) => {
  const doc = useMindmapStore((state) => state.doc);
  const { t } = useEditorI18n();
  const { status, imageTooLarge, format, runExport } = useExportAction();

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const baseName = sheet.title.replace(/[\\/:*?"<>|]/g, "_") || "mindmap";

  return (
    <FileDialog title={t.exportModal.title} description={t.exportModal.desc} onClose={onClose}>
      <div className="mb-2 text-[11px] font-semibold text-slate-500">{t.exportModal.exportHeading}</div>
      <fieldset disabled={status === "exporting"} aria-label={t.exportModal.exportHeading} className="grid grid-cols-2 gap-2.5 text-xs max-sm:grid-cols-1">
        <ExportBtn
          badge="JSON"
          badgeClass="bg-indigo-50 text-indigo-600"
          label={t.exportModal.backupLabel}
          desc={t.exportModal.backupDesc}
          onClick={() => void runExport(() => downloadBlob(new Blob([JSON.stringify(doc)], { type: "application/json" }), `${baseName}.loomind.json`))}
        />
        <ExportBtn
          badge="XMIND"
          badgeClass="bg-red-50 text-red-600"
          label={t.exportModal.xmindLabel}
          desc={t.exportModal.xmindDesc}
          onClick={() => void runExport(() => {
            const bytes = exportToXMind(doc);
            downloadBlob(new Blob([bytes.buffer as ArrayBuffer], { type: "application/zip" }), `${baseName}.xmind`);
          })}
        />
        <ExportBtn
          badge="PDF"
          badgeClass="bg-rose-50 text-rose-600"
          label={status === "exporting" && format === "pdf" ? t.exportModal.pdfExporting : t.exportModal.pdfLabel}
          desc={t.exportModal.pdfDesc}
          onClick={() => void runExport(() => exportToVectorPdf(doc, layout, `${baseName}.pdf`), "pdf")}
        />
        <ExportBtn
          badge="PNG 1×"
          badgeClass="bg-sky-50 text-sky-600"
          label={t.exportModal.png1xLabel}
          desc={t.exportModal.png1xDesc}
          onClick={() => void runExport(() => exportToPngFile(doc, layout, { scale: 1, filename: `${baseName}@1x.png` }))}
        />
        <ExportBtn
          badge="PNG 2×"
          badgeClass="bg-sky-50 text-sky-600"
          label={t.exportModal.png2xLabel}
          desc={t.exportModal.png2xDesc}
          onClick={() => void runExport(() => exportToPngFile(doc, layout, { scale: 2, filename: `${baseName}@2x.png` }))}
        />
        <ExportBtn
          badge="PNG 3×"
          badgeClass="bg-cyan-50 text-cyan-700"
          label={t.exportModal.png3xLabel}
          desc={t.exportModal.png3xDesc}
          onClick={() =>
            void runExport(() => exportToPngFile(doc, layout, {
              scale: 3,
              transparentBg: true,
              filename: `${baseName}@3x-transparent.png`,
            }))
          }
        />
        <ExportBtn
          badge="SVG"
          badgeClass="bg-amber-50 text-amber-700"
          label={t.exportModal.svgLabel}
          desc={t.exportModal.svgDesc}
          onClick={() => void runExport(() => exportToSvgFile(doc, layout, `${baseName}.svg`))}
        />
        <ExportBtn
          badge="PPTX"
          badgeClass="bg-orange-50 text-orange-600"
          label={t.exportModal.pptxLabel}
          desc={t.exportModal.pptxDesc}
          onClick={() => void runExport(() => exportPitchToPptx(doc, `${baseName}.pptx`))}
        />
        <ExportBtn
          badge="MD"
          badgeClass="bg-slate-100 text-slate-700"
          label={t.exportModal.mdLabel}
          desc={t.exportModal.mdDesc}
          onClick={() => void runExport(() => {
            const md = exportToMarkdown(doc);
            downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${baseName}.md`);
          })}
        />
        <ExportBtn
          badge="OPML"
          badgeClass="bg-emerald-50 text-emerald-700"
          label={t.exportModal.opmlLabel}
          desc={t.exportModal.opmlDesc}
          onClick={() => void runExport(() => {
            const opml = exportToOpml(doc);
            downloadBlob(new Blob([opml], { type: "text/xml;charset=utf-8" }), `${baseName}.opml`);
          })}
        />
      </fieldset>
      {status === "exporting" && <p role="status" className="mt-3 text-sm text-slate-600">{t.exportModal.exporting}</p>}
      {status === "success" && <p role="status" className="mt-3 text-sm text-slate-600">{t.exportModal.downloadStarted}</p>}
      {status === "error" && <p role="alert" className="mt-3 text-sm text-red-700">{imageTooLarge ? t.exportModal.imageTooLarge : format === "pdf" ? t.exportModal.pdfError : t.exportModal.exportError}</p>}
    </FileDialog>
  );
};

const ExportBtn: React.FC<{
  badge: string;
  badgeClass: string;
  label: string;
  desc: string;
  onClick: () => void;
}> = ({ badge, badgeClass, label, desc, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className="flex items-center gap-3 rounded-xl border border-slate-200/90 bg-white px-3 py-2.5 text-left transition hover:border-blue-500 hover:bg-blue-50/30 hover:shadow-xs disabled:cursor-wait disabled:opacity-50"
  >
    <span className={`flex h-9 w-12 shrink-0 items-center justify-center rounded-lg font-mono text-[10px] font-bold ${badgeClass}`}>
      {badge}
    </span>
    <div className="min-w-0">
      <div className="font-semibold text-slate-800">{label}</div>
      <div className="mt-0.5 truncate text-[10px] text-slate-500">{desc}</div>
    </div>
  </button>
);
