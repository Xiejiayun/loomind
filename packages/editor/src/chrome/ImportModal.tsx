import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import {
  analyzeXMindImport,
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  importLoomindBackup,
  MAX_OFFICE_ZIP_BYTES,
  parseOfficeSource,
  type MindmapDocument,
  type OfficeFormat,
  type OfficeParseOptions,
  type OfficeParseResult,
  type XMindDiagnosticsReport,
} from "@loomind/core";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { FileDialog } from "./FileDialog.js";
import { buildAppendImportedSheetsBatch } from "./import-merge.js";

const MAX_XMIND_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_IMPORT_BYTES = 16 * 1024 * 1024;
const CLOUD_JSON_BUDGET_BYTES = 4 * 1024 * 1024;
const OFFICE_EXTS: Record<string, OfficeFormat> = {
  ".docx": "docx",
  ".pptx": "pptx",
  ".xlsx": "xlsx",
};
const LEGACY_OFFICE_EXTS = new Set([".doc", ".ppt", ".xls"]);
const readMarkdown = async (file: File) => importFromMarkdown(await file.text());
const readOpml = async (file: File) => importFromOpml(await file.text());
const readers: Record<string, (file: File) => Promise<MindmapDocument>> = {
  ".xmind": async (file) => importFromXMind(new Uint8Array(await file.arrayBuffer())),
  ".json": async (file) => importLoomindBackup(await file.text()),
  ".md": readMarkdown, ".markdown": readMarkdown, ".opml": readOpml, ".xml": readOpml,
};

export function ImportModal({ isDark = false, onClose }: { isDark?: boolean; onClose: () => void }) {
  const { locale, t: { cancel, structures, importModal: messages } } = useEditorI18n();
  const currentDoc = useMindmapStore((state) => state.doc);
  const dispatch = useMindmapStore((state) => state.dispatch);
  const replaceDocument = useMindmapStore((state) => state.replaceDocument);
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [pendingDoc, setPendingDoc] = useState<{ doc: MindmapDocument; name: string } | null>(null);
  const [officePreview, setOfficePreview] = useState<{
    bytes: Uint8Array;
    format: OfficeFormat;
    result: OfficeParseResult;
    name: string;
    structure: NonNullable<OfficeParseOptions["structure"]>;
    selectedSheets: string[];
    headerRow: number | undefined;
  } | null>(null);
  const [xmindReport, setXmindReport] = useState<{ report: XMindDiagnosticsReport; doc: MindmapDocument; name: string } | null>(null);

  const defaultStructureFor = (fmt: OfficeFormat): NonNullable<OfficeParseOptions["structure"]> =>
    fmt === "docx" ? "mindmap" : fmt === "pptx" ? "logic" : "treeTable";

  const structureOptionsFor = (fmt: OfficeFormat): Array<{ value: NonNullable<OfficeParseOptions["structure"]>; label: string }> => {
    if (fmt === "docx") {
      return [
        { value: "mindmap", label: structures.mindmap },
        { value: "logic", label: structures.logic },
      ];
    }
    if (fmt === "pptx") {
      return [
        { value: "logic", label: structures.logic },
        { value: "timeline", label: structures.timeline },
      ];
    }
    return [
      { value: "treeTable", label: structures.treeTable },
      { value: "matrix", label: structures.matrix },
    ];
  };

  function reparseOffice(
    next: {
      bytes: Uint8Array;
      format: OfficeFormat;
      name: string;
      structure: NonNullable<OfficeParseOptions["structure"]>;
      selectedSheets: string[];
      headerRow: number | undefined;
    },
  ) {
    try {
      const result = parseOfficeSource(next.bytes, next.format, {
        fileName: next.name,
        structure: next.structure,
        ...(next.format === "xlsx"
          ? { selectedSheets: next.selectedSheets, headerRow: next.headerRow }
          : {}),
      });
      setError("");
      setOfficePreview({ ...next, result });
    } catch (reason) {
      setError(messages.importError(reason instanceof Error ? reason.message : String(reason)));
    }
  }

  function appendImportedDoc(importedDoc: MindmapDocument) {
    const built = buildAppendImportedSheetsBatch(currentDoc, importedDoc);
    if ("error" in built) {
      setError(
        messages.importError(
          built.error === "SHEET_LIMIT"
            ? "Maximum sheet count exceeded (50)."
            : "Maximum topic count exceeded (10,000).",
        ),
      );
      return;
    }
    dispatch(built.batch);
    onClose();
  }

  async function importFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file || reading) return;
    input.value = "";
    const dotIdx = file.name.lastIndexOf(".");
    const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
    if (LEGACY_OFFICE_EXTS.has(ext)) {
      setError(messages.legacyOfficeUnsupported(ext, `.${ext.slice(1)}x`));
      return;
    }
    const officeFmt = OFFICE_EXTS[ext];
    const read = readers[ext];
    if (!read && !officeFmt) { setError(messages.unsupported); return; }
    const limit = ext === ".xmind" ? MAX_XMIND_FILE_BYTES : officeFmt ? MAX_OFFICE_ZIP_BYTES : MAX_TEXT_IMPORT_BYTES;
    if (file.size > limit) {
      setError(messages.fileTooLarge(Math.round(limit / (1024 * 1024))));
      return;
    }
    setError("");
    setPendingDoc(null);
    setOfficePreview(null);
    setXmindReport(null);
    setReading(true);
    try {
      if (officeFmt) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const structure = defaultStructureFor(officeFmt);
        const result = parseOfficeSource(bytes, officeFmt, { fileName: file.name, structure });
        if (fileRef.current !== input) return;
        setOfficePreview({
          bytes,
          format: officeFmt,
          result,
          name: file.name,
          structure,
          selectedSheets: result.sheetNames ? [...result.sheetNames] : [],
          headerRow: undefined,
        });
        return;
      }
      if (ext === ".xmind") {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const report = analyzeXMindImport(bytes, locale);
        const imported = importFromXMind(bytes);
        if (fileRef.current !== input) return;
        setXmindReport({ report, doc: imported, name: file.name });
        return;
      }
      const imported = await read(file);
      if (fileRef.current !== input) return;
      setPendingDoc({ doc: imported, name: file.name });
    } catch (reason) {
      setError(messages.importError(reason instanceof Error ? reason.message : String(reason)));
    } finally { setReading(false); }
  }

  return <FileDialog title={messages.title} description={messages.desc} isDark={isDark} onClose={onClose}>
    <input hidden ref={fileRef} type="file" accept={[...Object.keys(readers), ...Object.keys(OFFICE_EXTS)].join(",")} onChange={(event) => void importFile(event.currentTarget)} />
    <button type="button" disabled={reading} onClick={() => fileRef.current?.click()} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--lm-border-strong)] bg-[var(--lm-bg-elevated)] px-3 py-2 text-sm font-semibold text-[var(--lm-text-primary)] transition hover:border-[var(--lm-accent-border)] hover:bg-[var(--lm-bg-hover)] disabled:opacity-50">
      <FileUp className="h-4 w-4" /> {reading ? messages.reading : messages.chooseFile}
    </button>
    {pendingDoc && (
      <div className="mt-3 space-y-2.5 rounded-xl border border-amber-500/35 bg-amber-500/[0.08] p-3 text-xs">
        <div className="truncate font-semibold text-[var(--lm-text-primary)]">{pendingDoc.name}</div>
        <p className="text-[11px] leading-relaxed text-[var(--lm-text-secondary)]">
          {messages.replaceConfirm}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setPendingDoc(null)}
            className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
          >
            {cancel}
          </button>
          <button
            type="button"
            onClick={() => appendImportedDoc(pendingDoc.doc)}
            className="rounded-lg border border-[var(--lm-accent-border)] bg-[var(--lm-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] hover:bg-[var(--lm-bg-hover)]"
          >
            {messages.appendSheetsBtn(pendingDoc.doc.sheets.length)}
          </button>
          <button
            type="button"
            onClick={() => {
              replaceDocument(pendingDoc.doc);
              onClose();
            }}
            className="rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
          >
            {messages.confirmImport}
          </button>
        </div>
      </div>
    )}
    {officePreview && (
      <div className="mt-3 space-y-2 rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-elevated)] p-3 text-xs">
        <div className="flex items-center justify-between gap-2 font-semibold text-[var(--lm-text-primary)]">
          <span className="truncate">{officePreview.name}</span>
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] uppercase text-emerald-600 dark:text-emerald-300">
            {officePreview.result.format}
          </span>
        </div>
        <p className="text-[11px] text-[var(--lm-text-secondary)]">
          {messages.officeSummary(
            officePreview.result.format,
            officePreview.result.unitCount,
            officePreview.result.passages.length,
            Math.max(1, Math.round(officePreview.result.documentJsonBytes / 1024)),
          )}
        </p>
        <div className="space-y-2 rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-surface)] p-2.5">
          <label className="flex items-center justify-between gap-2 text-[11px]">
            <span className="text-[var(--lm-text-secondary)]">{messages.officeStructureLabel}</span>
            <select
              aria-label={messages.officeStructureLabel}
              value={officePreview.structure}
              onChange={(e) => {
                const nextStructure = e.target.value as NonNullable<OfficeParseOptions["structure"]>;
                reparseOffice({ ...officePreview, structure: nextStructure });
              }}
              className="rounded border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2 py-1 text-[11px] text-[var(--lm-text-primary)]"
            >
              {structureOptionsFor(officePreview.format).map((opt) => (
                <option key={opt.value} value={opt.value}>{opt.label}</option>
              ))}
            </select>
          </label>
          {officePreview.format === "xlsx" && (
            <>
              <label className="flex items-center justify-between gap-2 text-[11px]">
                <span className="text-[var(--lm-text-secondary)]">{messages.officeHeaderRowLabel}</span>
                <input
                  type="number"
                  min={1}
                  aria-label={messages.officeHeaderRowLabel}
                  placeholder={locale.startsWith("zh") ? "自动" : "Auto"}
                  value={officePreview.headerRow ?? ""}
                  onChange={(event) => {
                    const headerRow = event.target.value === "" ? undefined : Number(event.target.value);
                    reparseOffice({ ...officePreview, headerRow });
                  }}
                  className="w-20 rounded border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2 py-1 text-right text-[11px] text-[var(--lm-text-primary)]"
                />
              </label>
              {officePreview.result.sheetNames && officePreview.result.sheetNames.length > 1 && (
                <div className="space-y-1">
                  <div className="text-[11px] text-[var(--lm-text-secondary)]">{messages.officeSheetsLabel}</div>
                  <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                    {officePreview.result.sheetNames.map((sheetName) => {
                      const checked = officePreview.selectedSheets.includes(sheetName);
                      return (
                        <label
                          key={sheetName}
                          className="inline-flex cursor-pointer items-center gap-1 rounded border border-[var(--lm-border-subtle)] px-2 py-0.5 text-[11px]"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={(e) => {
                              const nextSheets = e.target.checked
                                ? [...officePreview.selectedSheets, sheetName]
                                : officePreview.selectedSheets.filter((s) => s !== sheetName);
                              if (nextSheets.length === 0) return;
                              reparseOffice({ ...officePreview, selectedSheets: nextSheets });
                            }}
                          />
                          <span className="max-w-[140px] truncate">{sheetName}</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
        {officePreview.result.documentJsonBytes > CLOUD_JSON_BUDGET_BYTES && (
          <p role="alert" className="text-[11px] font-medium text-amber-600 dark:text-amber-300">
            {messages.officeSizeWarning((officePreview.result.documentJsonBytes / (1024 * 1024)).toFixed(2))}
          </p>
        )}
        {officePreview.result.warnings.length > 0 && (
          <ul className="space-y-1 text-[11px] text-amber-600 dark:text-amber-300">
            {officePreview.result.warnings.map((w, idx) => (
              <li key={idx}>• {w}</li>
            ))}
          </ul>
        )}
        <p className="text-[11px] leading-relaxed text-[var(--lm-text-secondary)]">
          {messages.replaceConfirm}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setOfficePreview(null)}
            className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
          >
            {cancel}
          </button>
          <button
            type="button"
            disabled={Boolean(error) || officePreview.result.documentJsonBytes > CLOUD_JSON_BUDGET_BYTES ||
              (officePreview.format === "xlsx" && officePreview.result.passages.length === 0)}
            onClick={() => appendImportedDoc(officePreview.result.document)}
            className="rounded-lg border border-[var(--lm-accent-border)] bg-[var(--lm-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] hover:bg-[var(--lm-bg-hover)] disabled:opacity-50"
          >
            {messages.appendSheetsBtn(officePreview.result.document.sheets.length)}
          </button>
          <button
            type="button"
            disabled={Boolean(error) || officePreview.result.documentJsonBytes > CLOUD_JSON_BUDGET_BYTES ||
              (officePreview.format === "xlsx" && officePreview.result.passages.length === 0)}
            onClick={() => {
              replaceDocument(officePreview.result.document);
              onClose();
            }}
            className="rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)] disabled:opacity-50"
          >
            {messages.confirmImport}
          </button>
        </div>
      </div>
    )}
    {xmindReport && (
      <div className="mt-3 space-y-2 rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-elevated)] p-3 text-xs">
        <div className="flex items-center justify-between gap-2 font-semibold text-[var(--lm-text-primary)]">
          <span className="truncate">{xmindReport.name}</span>
          <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-600 dark:text-emerald-300">
            {xmindReport.report.format === "xmind-xml-legacy" ? "XMind 8 XML" : "XMind JSON"}
          </span>
        </div>
        <div className="text-[11px] text-[var(--lm-text-secondary)]">
          <strong>{messages.preservedLabel}</strong>
          {xmindReport.report.preserved.join(" · ")}
        </div>
        {xmindReport.report.downgraded.length > 0 && (
          <ul className="space-y-1 text-[11px] text-amber-600 dark:text-amber-300">
            {xmindReport.report.downgraded.map((item) => (
              <li key={item.feature}>
                <strong>{item.feature}</strong> ({item.count}) — {item.advice}
              </li>
            ))}
          </ul>
        )}
        <p className="text-[11px] leading-relaxed text-[var(--lm-text-secondary)]">
          {messages.replaceConfirm}
        </p>
        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setXmindReport(null)}
            className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
          >
            {cancel}
          </button>
          <button
            type="button"
            onClick={() => appendImportedDoc(xmindReport.doc)}
            className="rounded-lg border border-[var(--lm-accent-border)] bg-[var(--lm-bg-elevated)] px-3 py-1.5 text-xs font-medium text-[var(--lm-text-primary)] hover:bg-[var(--lm-bg-hover)]"
          >
            {messages.appendSheetsBtn(xmindReport.doc.sheets.length)}
          </button>
          <button
            type="button"
            onClick={() => {
              replaceDocument(xmindReport.doc);
              onClose();
            }}
            className="rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
          >
            {messages.confirmImport}
          </button>
        </div>
      </div>
    )}
    {error && <p role="alert" className={`mt-3 text-sm ${isDark ? "text-red-400" : "text-red-700"}`}>{error}</p>}
  </FileDialog>;
}
