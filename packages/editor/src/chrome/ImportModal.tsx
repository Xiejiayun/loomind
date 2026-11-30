import { useRef, useState } from "react";
import { FileUp } from "lucide-react";
import { importFromMarkdown, importFromOpml, importFromXMind, importLoomindBackup, type MindmapDocument } from "@mindmap/core";
import { useMindmapStore } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import { FileDialog } from "./FileDialog.js";

const readMarkdown = async (file: File) => importFromMarkdown(await file.text());
const readOpml = async (file: File) => importFromOpml(await file.text());
const readers: Record<string, (file: File) => Promise<MindmapDocument>> = {
  ".xmind": async (file) => importFromXMind(new Uint8Array(await file.arrayBuffer())),
  ".json": async (file) => importLoomindBackup(await file.text()),
  ".md": readMarkdown, ".markdown": readMarkdown, ".opml": readOpml, ".xml": readOpml,
};

export function ImportModal({ onClose }: { onClose: () => void }) {
  const { t: { importModal: messages } } = useEditorI18n();
  const replaceDocument = useMindmapStore((state) => state.replaceDocument);
  const fileRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");

  async function importFile(input: HTMLInputElement) {
    const file = input.files?.[0];
    if (!file || reading) return;
    input.value = "";
    const read = readers[file.name.slice(file.name.lastIndexOf(".")).toLowerCase()];
    if (!read) { setError(messages.unsupported); return; }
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

  return <FileDialog title={messages.title} description={messages.desc} onClose={onClose}>
    <input hidden ref={fileRef} type="file" accept={Object.keys(readers).join(",")} onChange={(event) => void importFile(event.currentTarget)} />
    <button type="button" disabled={reading} onClick={() => fileRef.current?.click()} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:border-blue-400 hover:text-blue-600 disabled:opacity-50">
      <FileUp className="h-4 w-4" /> {reading ? messages.reading : messages.chooseFile}
    </button>
    {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
  </FileDialog>;
}
