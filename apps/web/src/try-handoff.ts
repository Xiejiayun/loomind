import { MindmapDocumentSchema, type MindmapDocument } from "@mindmap/core";
import type { AiChatMessage } from "@mindmap/editor";

// Temporary read-only compatibility for users who clicked "Sign in to save" from /try
// before its removal; safe to delete after the two-week transition window.
const TRY_IMPORT_KEY = "loomind:try-import:v1";
const TRY_CHAT_IMPORT_KEY = "loomind:try-chat-import:v1";

export function stageTryDocument(doc: MindmapDocument, chatMessages?: AiChatMessage[]): boolean {
  try {
    const parsed = MindmapDocumentSchema.safeParse(doc);
    if (!parsed.success) return false;
    sessionStorage.setItem(TRY_IMPORT_KEY, JSON.stringify(parsed.data));
    if (chatMessages && chatMessages.length > 0) {
      sessionStorage.setItem(TRY_CHAT_IMPORT_KEY, JSON.stringify(chatMessages));
    } else {
      sessionStorage.removeItem(TRY_CHAT_IMPORT_KEY);
    }
    return true;
  } catch {
    return false;
  }
}

export function readStagedTryDocument(): MindmapDocument | null {
  try {
    const raw = sessionStorage.getItem(TRY_IMPORT_KEY);
    if (!raw) return null;
    const parsed = MindmapDocumentSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      sessionStorage.removeItem(TRY_IMPORT_KEY);
      return null;
    }
    return parsed.data;
  } catch {
    try {
      sessionStorage.removeItem(TRY_IMPORT_KEY);
    } catch {
      // Ignore storage access errors
    }
    return null;
  }
}

export function readStagedTryChat(): AiChatMessage[] | null {
  try {
    const raw = sessionStorage.getItem(TRY_CHAT_IMPORT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      sessionStorage.removeItem(TRY_CHAT_IMPORT_KEY);
      return null;
    }
    return parsed as AiChatMessage[];
  } catch {
    try {
      sessionStorage.removeItem(TRY_CHAT_IMPORT_KEY);
    } catch {
      // Ignore storage access errors
    }
    return null;
  }
}

export function clearStagedTryImport(): void {
  try {
    sessionStorage.removeItem(TRY_IMPORT_KEY);
    sessionStorage.removeItem(TRY_CHAT_IMPORT_KEY);
  } catch {
    // Ignore storage access errors
  }
}
