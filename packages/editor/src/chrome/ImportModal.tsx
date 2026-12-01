import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { importFromMarkdown, importFromOpml, importFromXMind, importLoomindBackup, type MindmapDocument } from "@loomind/core";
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
  const { t: { importModal: messages } } = useEditorI18n();
  const replaceDocument = useMindmapStore((state) => state.replaceDocument);
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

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
    setReading(true);
    try {
      const imported = await read(file);
      if (fileRef.current !== input || !window.confirm(messages.replaceConfirm)) return;
      replaceDocument(imported);
      onClose();
    } catch (reason) {
      setError(messages.importError(reason instanceof Error ? reason.message : String(reason)));
    } finally { setReading(false); }
  }

  return <FileDialog title={messages.title} description={messages.desc} isDark={isDark} onClose={onClose}>
    <input hidden ref={fileRef} type="file" accept={Object.keys(readers).join(",")} onChange={(event) => void importFile(event.currentTarget)} />
    <button type="button" disabled={reading} onClick={() => fileRef.current?.click()} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-[var(--lm-border-strong)] bg-[var(--lm-bg-elevated)] px-3 py-2 text-sm font-semibold text-[var(--lm-text-primary)] transition hover:border-[var(--lm-accent-border)] hover:bg-[var(--lm-bg-hover)] disabled:opacity-50">
      <FileUp className="h-4 w-4" /> {reading ? messages.reading : messages.chooseFile}
    </button>
    {error && <p role="alert" className={`mt-3 text-sm ${isDark ? "text-red-400" : "text-red-700"}`}>{error}</p>}
  </FileDialog>;
}
