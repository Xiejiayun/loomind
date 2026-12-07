import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import {
  analyzeXMindImport,
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  importLoomindBackup,
  type MindmapDocument,
  type XMindDiagnosticsReport,
} from "@loomind/core";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { FileDialog } from "./FileDialog.js";

const MAX_XMIND_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_IMPORT_BYTES = 16 * 1024 * 1024;
const readMarkdown = async (file: File) => importFromMarkdown(await file.text());
const readOpml = async (file: File) => importFromOpml(await file.text());
const readers: Record<string, (file: File) => Promise<MindmapDocument>> = {
  ".xmind": async (file) => importFromXMind(new Uint8Array(await file.arrayBuffer())),
  ".json": async (file) => importLoomindBackup(await file.text()),
  ".md": readMarkdown, ".markdown": readMarkdown, ".opml": readOpml, ".xml": readOpml,
};

export function ImportModal({ isDark = false, onClose }: { isDark?: boolean; onClose: () => void }) {
  const { locale, t: { importModal: messages } } = useEditorI18n();
  const isZh = locale === "zh";
  const replaceDocument = useMindmapStore((state) => state.replaceDocument);
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const [pendingDoc, setPendingDoc] = useState<{ doc: MindmapDocument; name: string } | null>(null);
  const [xmindReport, setXmindReport] = useState<{ report: XMindDiagnosticsReport; doc: MindmapDocument; name: string } | null>(null);

  async function importFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file || reading) return;
    input.value = "";
    const ext = file.name.slice(file.name.lastIndexOf(".")).toLowerCase();
    const read = readers[ext];
    if (!read) { setError(messages.unsupported); return; }
    const limit = ext === ".xmind" ? MAX_XMIND_FILE_BYTES : MAX_TEXT_IMPORT_BYTES;
    if (file.size > limit) {
      setError(messages.fileTooLarge(Math.round(limit / (1024 * 1024))));
      return;
    }
    setError("");
    setPendingDoc(null);
    setXmindReport(null);
    setReading(true);
    try {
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
    <input hidden ref={fileRef} type="file" accept={Object.keys(readers).join(",")} onChange={(event) => void importFile(event.currentTarget)} />
    <button type="button" disabled={reading} onClick={() => fileRef.current?.click()} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--lm-border-strong)] bg-[var(--lm-bg-elevated)] px-3 py-2 text-sm font-semibold text-[var(--lm-text-primary)] transition hover:border-[var(--lm-accent-border)] hover:bg-[var(--lm-bg-hover)] disabled:opacity-50">
      <FileUp className="h-4 w-4" /> {reading ? messages.reading : messages.chooseFile}
    </button>
    {pendingDoc && (
      <div className="mt-3 space-y-2.5 rounded-xl border border-amber-500/35 bg-amber-500/[0.08] p-3 text-xs">
        <div className="truncate font-semibold text-[var(--lm-text-primary)]">{pendingDoc.name}</div>
        <p className="text-[11px] leading-relaxed text-[var(--lm-text-secondary)]">
          {messages.replaceConfirm}
        </p>
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setPendingDoc(null)}
            className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
          >
            {isZh ? "取消" : "Cancel"}
          </button>
          <button
            type="button"
            onClick={() => {
              replaceDocument(pendingDoc.doc);
              onClose();
            }}
            className="rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
          >
            {isZh ? "确认替换并导入" : "Confirm & Import"}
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
          <strong>{isZh ? "完整保留：" : "Preserved: "}</strong>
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
        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={() => setXmindReport(null)}
            className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)]"
          >
            {isZh ? "取消" : "Cancel"}
          </button>
          <button
            type="button"
            onClick={() => {
              replaceDocument(xmindReport.doc);
              onClose();
            }}
            className="rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
          >
            {isZh ? "确认替换并导入" : "Confirm & Import"}
          </button>
        </div>
      </div>
    )}
    {error && <p role="alert" className={`mt-3 text-sm ${isDark ? "text-red-400" : "text-red-700"}`}>{error}</p>}
  </FileDialog>;
}
