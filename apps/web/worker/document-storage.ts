import type { MindmapDocument, MindmapSheet } from "@mindmap/core/model";
import { DRAFT_LIMIT, DRAFT_SIZE_ERROR } from "../src/drafts/shared.js";
import { HttpError } from "./http.js";

const INLINE_BYTES = 1024 * 1024;
const INLINE_ROW_BUDGET = 1_900_000;
const BLOCK_CHARS = 256 * 1024;
const encoder = new TextEncoder();

export async function packDocument(text: string, title: string) {
  const blocks = new Map<string, string>();
  const bytes = encoder.encode(text).byteLength;
  if (bytes > DRAFT_LIMIT) throw new HttpError(413, DRAFT_SIZE_ERROR);
  const titleBytes = encoder.encode(title).byteLength;
  const indexTitle = titleBytes <= INLINE_BYTES ? title : title.slice(0, 512).replace(/[\uD800-\uDBFF]$/, "");
  if (bytes <= INLINE_BYTES && bytes + titleBytes <= INLINE_ROW_BUDGET) return { stored: text, blocks, indexTitle, bytes };

  const digests: string[] = [];
  // Split from the end: editing a title near the start need not rewrite the trailing image data.
  for (let end = text.length; end > 0;) {
    let start = Math.max(0, end - BLOCK_CHARS);
    if (start && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start--;
    const content = text.slice(start, end);
    const hash = await crypto.subtle.digest("SHA-256", encoder.encode(content));
    const digest = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
    digests.push(digest);
    blocks.set(digest, content);
    end = start;
  }
  return { stored: JSON.stringify(digests.reverse()), blocks, indexTitle, bytes };
}

export async function unpackDocument(db: D1Database, id: string, stored: string): Promise<MindmapDocument> {
  if (!stored.startsWith("[")) return JSON.parse(stored);
  const { results } = await db.prepare(`
    SELECT block.content FROM json_each(?) AS part
    LEFT JOIN mindmap_document_blocks AS block ON block.mindmap_id = ? AND block.digest = part.value
    ORDER BY part.key
  `).bind(stored, id).all<{ content: string | null }>();
  if (!results.length || results.some((part) => part.content === null)) throw new HttpError(503, "云端导图数据不完整，请保留本机副本并重试。");
  return JSON.parse(results.map((part) => part.content).join(""));
}

/**
 * Extracts the top-level `"sheets": [...]` JSON array from a prefix of a serialized document
 * without parsing trailing `"assets"` base64 payloads. Returns null if the array is incomplete
 * or if the prefix does not match top-level JSON structure.
 */
export function extractSheetsArrayJson(prefix: string): string | null {
  let i = 0;
  const len = prefix.length;
  const skipWs = () => {
    while (i < len && (prefix[i] === " " || prefix[i] === "\n" || prefix[i] === "\r" || prefix[i] === "\t")) i += 1;
  };
  const readString = (): string | null => {
    if (prefix[i] !== '"') return null;
    const start = i;
    i += 1;
    while (i < len) {
      const ch = prefix[i++];
      if (ch === "\\") {
        if (i >= len) return null;
        i += 1;
      } else if (ch === '"') {
        return prefix.slice(start + 1, i - 1);
      }
    }
    return null;
  };
  const skipValue = (): boolean => {
    skipWs();
    if (i >= len) return false;
    const ch = prefix[i];
    if (ch === '"') return readString() !== null;
    if (ch === "{" || ch === "[") {
      const open = ch;
      const close = ch === "{" ? "}" : "]";
      let depth = 0;
      let inStr = false;
      while (i < len) {
        const c = prefix[i++];
        if (inStr) {
          if (c === "\\") {
            if (i >= len) return false;
            i += 1;
          } else if (c === '"') {
            inStr = false;
          }
        } else if (c === '"') {
          inStr = true;
        } else if (c === open) {
          depth += 1;
        } else if (c === close) {
          depth -= 1;
          if (depth === 0) return true;
        }
      }
      return false;
    }
    while (i < len && !",}] \n\r\t".includes(prefix[i])) i += 1;
    return i < len;
  };

  skipWs();
  if (prefix[i] !== "{") return null;
  i += 1;
  while (i < len) {
    skipWs();
    if (prefix[i] === "}") return null;
    const key = readString();
    if (key === null) return null;
    skipWs();
    if (prefix[i] !== ":") return null;
    i += 1;
    skipWs();
    if (key === "sheets") {
      if (prefix[i] !== "[") return null;
      const start = i;
      if (!skipValue()) return null;
      return prefix.slice(start, i);
    }
    if (!skipValue()) return null;
    skipWs();
    if (prefix[i] === ",") {
      i += 1;
      continue;
    }
    return null;
  }
  return null;
}

/**
 * Loads only `sheets` for topic lookup (e.g. review comments), reading chunked D1 blocks
 * incrementally and stopping before fetching trailing multi-MiB image asset blocks.
 */
export async function unpackDocumentSheets(db: D1Database, id: string, stored: string): Promise<MindmapSheet[]> {
  if (!stored.startsWith("[")) {
    const slice = extractSheetsArrayJson(stored);
    if (slice) return JSON.parse(slice) as MindmapSheet[];
    return (JSON.parse(stored) as MindmapDocument).sheets;
  }
  const digests = JSON.parse(stored) as string[];
  if (!Array.isArray(digests) || digests.length === 0) {
    throw new HttpError(503, "云端导图数据不完整，请保留本机副本并重试。");
  }
  let prefix = "";
  for (const digest of digests) {
    const row = await db.prepare("SELECT content FROM mindmap_document_blocks WHERE mindmap_id = ? AND digest = ?")
      .bind(id, digest).first<{ content: string }>();
    if (!row) throw new HttpError(503, "云端导图数据不完整，请保留本机副本并重试。");
    prefix += row.content;
    const slice = extractSheetsArrayJson(prefix);
    if (slice) return JSON.parse(slice) as MindmapSheet[];
  }
  return (JSON.parse(prefix) as MindmapDocument).sheets;
}

export function writeBlocks(db: D1Database, id: string, token: string, blocks: Map<string, string>) {
  return Array.from(blocks, ([digest, content]) => db.prepare(`
    INSERT INTO mindmap_document_blocks (mindmap_id, digest, content)
    SELECT id, ?, ? FROM mindmaps WHERE id = ? AND save_token = ?
    ON CONFLICT(mindmap_id, digest) DO NOTHING
  `).bind(digest, content, id, token));
}

export function pruneBlocks(db: D1Database, id: string, token: string) {
  return db.prepare(`
    DELETE FROM mindmap_document_blocks WHERE mindmap_id = ?
      AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND save_token = ?)
      AND digest NOT IN (
        SELECT part.value FROM mindmap_revisions AS rev,
          json_each(CASE WHEN substr(rev.document, 1, 1) = '[' THEN rev.document ELSE '[]' END) AS part
        WHERE rev.mindmap_id = ?
      )
  `).bind(id, id, token, id);
}
