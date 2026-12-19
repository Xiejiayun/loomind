import { MindmapDocumentSchema, sameDocument, type MindmapDocument } from "@mindmap/core";
import type { AiChatMessage } from "@mindmap/editor";

export const SANDBOX_DRAFT_KEY = "loomind:sandbox-draft:v1";
const TRY_IMPORT_KEY = "loomind:try-import:v1";
const LEGACY_CHAT_KEY = "loomind:try-chat-import:v1";

export function stageTryDocument(doc: MindmapDocument, chatMessages?: AiChatMessage[]): boolean {
  try {
    const parsed = MindmapDocumentSchema.safeParse(doc);
    if (!parsed.success) return false;
    sessionStorage.setItem(TRY_IMPORT_KEY, JSON.stringify({ document: parsed.data, chat: chatMessages }));
    return true;
  } catch {
    return false;
  }
}

function readLegacyChat(): unknown {
  try {
    const raw = sessionStorage.getItem(LEGACY_CHAT_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function readStagedTryImport(): { document: MindmapDocument; chat: AiChatMessage[] | null } | null {
  try {
    const raw = sessionStorage.getItem(TRY_IMPORT_KEY);
    if (!raw) return null;
    const entry: unknown = JSON.parse(raw);
    const wrapped = entry !== null && typeof entry === "object" && "document" in entry;
    const parsed = MindmapDocumentSchema.safeParse(wrapped ? entry.document : entry);
    if (!parsed.success) return null;
    const chat = wrapped ? ("chat" in entry ? entry.chat : null) : readLegacyChat();
    return { document: parsed.data, chat: Array.isArray(chat) && chat.length ? chat : null };
  } catch {
    return null;
  }
}

export function clearStagedTryImport(imported?: MindmapDocument): void {
  try {
    sessionStorage.removeItem(TRY_IMPORT_KEY);
    sessionStorage.removeItem(LEGACY_CHAT_KEY);
    if (!imported) return;
    const raw = localStorage.getItem(SANDBOX_DRAFT_KEY);
    if (!raw) return;
    const saved = MindmapDocumentSchema.safeParse(JSON.parse(raw));
    if (saved.success && sameDocument(saved.data, imported)) localStorage.removeItem(SANDBOX_DRAFT_KEY);
  } catch {
    return;
  }
}
