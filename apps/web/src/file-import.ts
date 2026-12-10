import {
  importFromMarkdown,
  importFromOpml,
  importFromXMind,
  importLoomindBackup,
  type MindmapDocument,
} from "@mindmap/core";
import { getWebMessages } from "./i18n.js";

const MAX_XMIND_FILE_BYTES = 32 * 1024 * 1024;
const MAX_TEXT_IMPORT_BYTES = 16 * 1024 * 1024;

export const SUPPORTED_IMPORT_EXTENSIONS = [".xmind", ".md", ".markdown", ".opml", ".xml", ".json"] as const;

export async function importMindmapFile(file: File): Promise<MindmapDocument> {
  const messages = getWebMessages().home;
  const dotIdx = file.name.lastIndexOf(".");
  const ext = dotIdx >= 0 ? file.name.slice(dotIdx).toLowerCase() : "";
  const limit = ext === ".xmind" ? MAX_XMIND_FILE_BYTES : MAX_TEXT_IMPORT_BYTES;

  if (!SUPPORTED_IMPORT_EXTENSIONS.includes(ext as (typeof SUPPORTED_IMPORT_EXTENSIONS)[number])) {
    throw new Error(messages.importUnsupported);
  }
  if (file.size > limit) {
    throw new Error(messages.importTooLarge(Math.round(limit / (1024 * 1024))));
  }

  try {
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
