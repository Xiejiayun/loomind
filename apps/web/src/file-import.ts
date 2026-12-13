import {
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  importLoomindBackup,
  MAX_OFFICE_ZIP_BYTES,
  parseOfficeSource,
  type MindmapDocument,
  type OfficeFormat,
} from "@mindmap/core";
import { DRAFT_LIMIT } from "./drafts/shared.js";
import { getWebMessages } from "./i18n.js";

const MAX_XMIND_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_IMPORT_BYTES = 16 * 1024 * 1024;

const OFFICE_EXTS: Record<string, OfficeFormat> = {
  ".docx": "docx",
  ".pptx": "pptx",
  ".xlsx": "xlsx",
};
const LEGACY_OFFICE_EXTS = new Set([".doc", ".ppt", ".xls"]);

export const SUPPORTED_IMPORT_EXTENSIONS = [
  ".xmind",
  ".docx",
  ".pptx",
  ".xlsx",
  ".md",
  ".markdown",
  ".opml",
  ".xml",
  ".json",
] as const;

export async function importMindmapFile(file: File): Promise<MindmapDocument> {
  const messages = getWebMessages().home;
  const dotIdx = file.name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";

  if (LEGACY_OFFICE_EXTS.has(ext)) {
    throw new Error(
      messages.importFailed(
        `Legacy binary format (${ext}) is not supported directly. Save as modern .${ext.slice(1)}x first.`,
      ),
    );
  }

  const officeFmt = OFFICE_EXTS[ext];
  const limit = ext === ".xmind" ? MAX_XMIND_FILE_BYTES : officeFmt ? MAX_OFFICE_ZIP_BYTES : MAX_TEXT_IMPORT_BYTES;

  if (!SUPPORTED_IMPORT_EXTENSIONS.includes(ext as (typeof SUPPORTED_IMPORT_EXTENSIONS)[number])) {
    throw new Error(messages.importUnsupported);
  }
  if (file.size > limit) {
    throw new Error(messages.importTooLarge(Math.round(limit / (1024 * 1024))));
  }

  try {
    if (officeFmt) {
      const parsed = parseOfficeSource(new Uint8Array(await file.arrayBuffer()), officeFmt, { fileName: file.name });
      if (parsed.documentJsonBytes > DRAFT_LIMIT) {
        const mb = (parsed.documentJsonBytes / (1024 * 1024)).toFixed(2);
        throw new Error(`Imported mind map JSON (${mb} MiB) exceeds the 4 MiB cloud sync limit. Split the document or select fewer sections.`);
      }
      return parsed.document;
    }
    if (ext === ".xmind") {
      return importFromXMind(new Uint8Array(await file.arrayBuffer()));
    }
    if (ext === ".json") {
      return importLoomindBackup(await file.text());
    }
    if (ext === ".md" || ext === ".markdown") {
      return importFromMarkdown(await file.text());
    }
    return importFromOpml(await file.text());
  } catch (reason) {
    const detail = reason instanceof Error ? reason.message : String(reason);
    throw new Error(messages.importFailed(detail), { cause: reason });
  }
}
