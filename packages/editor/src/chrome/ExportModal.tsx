import React, { useState } from "react";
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
import { FileDialog } from "./FileDialog.js";

export const ExportModal: React.FC<{ layout: MindmapLayoutResult; onClose: () => void }> = ({ layout, onClose }) => {
  const doc = useMindmapStore((state) => state.doc);
  const { t } = useEditorI18n();
  const [pdfPending, setPdfPending] = useState(false);
  const [pdfError, setPdfError] = useState(false);

  const sheet = doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0];
  const baseName = sheet.title.replace(/[\\/:*?"<>|]/g, "_") || "mindmap";

  return (
    <FileDialog title={t.exportModal.title} description={t.exportModal.desc} onClose={onClose}>
      <div className="mb-2 text-[11px] font-semibold text-slate-500">{t.exportModal.exportHeading}</div>
      <div className="grid grid-cols-2 gap-2.5 text-xs max-sm:grid-cols-1">
        <ExportBtn
          badge="JSON"
          badgeClass="bg-indigo-50 text-indigo-600"
          label={t.exportModal.backupLabel}
          desc={t.exportModal.backupDesc}
          onClick={() => downloadBlob(new Blob([JSON.stringify(doc)], { type: "application/json" }), `${baseName}.loomind.json`)}
        />
        <ExportBtn
          badge="XMIND"
          badgeClass="bg-red-50 text-red-600"
          label={t.exportModal.xmindLabel}
          desc={t.exportModal.xmindDesc}
          onClick={() => {
            const bytes = exportToXMind(doc);
            downloadBlob(new Blob([bytes.buffer as ArrayBuffer], { type: "application/zip" }), `${baseName}.xmind`);
          }}
        />
        <ExportBtn
          badge="PDF"
          badgeClass="bg-rose-50 text-rose-600"
          label={pdfPending ? t.exportModal.pdfExporting : t.exportModal.pdfLabel}
          desc={t.exportModal.pdfDesc}
          disabled={pdfPending}
          onClick={() => {
            setPdfPending(true);
            setPdfError(false);
            void exportToVectorPdf(doc, layout, `${baseName}.pdf`)
              .catch((error: unknown) => { console.error("PDF export failed", error); setPdfError(true); })
              .finally(() => setPdfPending(false));
          }}
        />
        <ExportBtn
          badge="PNG 2×"
          badgeClass="bg-sky-50 text-sky-600"
          label={t.exportModal.png2xLabel}
          desc={t.exportModal.png2xDesc}
          onClick={() => void exportToPngFile(doc, layout, { scale: 2, filename: `${baseName}@2x.png` })}
        />
        <ExportBtn
          badge="PNG 3×"
          badgeClass="bg-cyan-50 text-cyan-700"
          label={t.exportModal.png3xLabel}
          desc={t.exportModal.png3xDesc}
          onClick={() =>
            void exportToPngFile(doc, layout, {
              scale: 3,
              transparentBg: true,
              filename: `${baseName}@3x-transparent.png`,
            })
          }
        />
        <ExportBtn
          badge="SVG"
          badgeClass="bg-amber-50 text-amber-700"
          label={t.exportModal.svgLabel}
          desc={t.exportModal.svgDesc}
          onClick={() => exportToSvgFile(doc, layout, `${baseName}.svg`)}
        />
        <ExportBtn
          badge="PPTX"
          badgeClass="bg-orange-50 text-orange-600"
          label={t.exportModal.pptxLabel}
          desc={t.exportModal.pptxDesc}
          onClick={() => void exportPitchToPptx(doc, `${baseName}.pptx`)}
        />
        <ExportBtn
          badge="MD"
          badgeClass="bg-slate-100 text-slate-700"
          label={t.exportModal.mdLabel}
          desc={t.exportModal.mdDesc}
          onClick={() => {
            const md = exportToMarkdown(doc);
            downloadBlob(new Blob([md], { type: "text/markdown;charset=utf-8" }), `${baseName}.md`);
          }}
        />
        <ExportBtn
          badge="OPML"
          badgeClass="bg-emerald-50 text-emerald-700"
          label={t.exportModal.opmlLabel}
          desc={t.exportModal.opmlDesc}
          onClick={() => {
            const opml = exportToOpml(doc);
            downloadBlob(new Blob([opml], { type: "text/xml;charset=utf-8" }), `${baseName}.opml`);
          }}
        />
      </div>
      {pdfError && <p role="alert" className="mt-3 text-xs text-red-600">{t.exportModal.pdfError}</p>}
    </FileDialog>
  );
};

const ExportBtn: React.FC<{
  badge: string;
  badgeClass: string;
  label: string;
  desc: string;
  onClick: () => void;
  disabled?: boolean;
}> = ({ badge, badgeClass, label, desc, onClick, disabled }) => (
  <button
    type="button"
    onClick={onClick}
    disabled={disabled}
    className="flex items-center gap-3 rounded-xl border border-slate-200/90 bg-white px-3 py-2.5 text-left transition hover:border-blue-500 hover:bg-blue-50/30 hover:shadow-xs"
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
