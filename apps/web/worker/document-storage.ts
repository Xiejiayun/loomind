import type { MindmapDocument, MindmapSheet } from "@mindmap/core/model";
import { DRAFT_LIMIT, DRAFT_SIZE_ERROR } from "../src/drafts/shared.js";
import {
  deleteMindmapBlobRefStatement,
  parseBlobPointer,
  prepareContentBlob,
  readContentBlobText,
  upsertMindmapBlobRefStatement,
  upsertMindmapContentBlobStatement,
  type PreparedBlob,
} from "./content-storage.js";
import type { DbClient } from "./db-session.js";
import { HttpError } from "./http.js";

const INLINE_BYTES = 1024 * 1024;
const BLOCK_CHARS = 256 * 1024;
const encoder = new TextEncoder();

export interface PackedDocument {
  stored: string;
  blob: PreparedBlob | null;
  blocks: Map<string, string>;
  indexTitle: string;
  bytes: number;
}

/**
 * Compresses and packs a serialized mindmap document.
 * Stores a 69-byte `"blob:<sha256>"` pointer in `mindmaps.document` backed by R2 (when bound)
 * or the RowID `content_blobs` table, falling back to legacy `mindmap_document_blocks` only for
 * incompressible payloads exceeding `MAX_D1_BLOB_BYTES` when R2 is not bound.
 */
export async function packDocument(env: Env, text: string, title: string): Promise<PackedDocument> {
  const blocks = new Map<string, string>();
  const bytes = encoder.encode(text).byteLength;
  if (bytes > DRAFT_LIMIT) throw new HttpError(413, DRAFT_SIZE_ERROR);
  const titleBytes = encoder.encode(title).byteLength;
  const indexTitle = titleBytes <= INLINE_BYTES ? title : title.slice(0, 512).replace(/[\uD800-\uDBFF]$/, "");

  const blob = await prepareContentBlob(env, text);
  if (blob) {
    return { stored: blob.pointer, blob, blocks, indexTitle, bytes };
  }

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
  return { stored: JSON.stringify(digests.reverse()), blob: null, blocks, indexTitle, bytes };
}

export async function unpackDocument(env: Env, db: DbClient, id: string, stored: string): Promise<MindmapDocument> {
  const sha = parseBlobPointer(stored);
  if (sha) {
    return JSON.parse(await readContentBlobText(env, db, sha)) as MindmapDocument;
  }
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
 * Loads only `sheets` for topic lookup (e.g. review comments), reading compressed blobs
 * or legacy chunked D1 blocks incrementally before fetching trailing image asset blocks.
 */
export async function unpackDocumentSheets(env: Env, db: DbClient, id: string, stored: string): Promise<MindmapSheet[]> {
  const sha = parseBlobPointer(stored);
  if (sha) {
    const text = await readContentBlobText(env, db, sha);
    const slice = extractSheetsArrayJson(text);
    if (slice) return JSON.parse(slice) as MindmapSheet[];
    return (JSON.parse(text) as MindmapDocument).sheets;
  }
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

export function writeBlocks(db: DbClient, id: string, token: string, blocks: Map<string, string>) {
  return Array.from(blocks, ([digest, content]) => db.prepare(`
    INSERT INTO mindmap_document_blocks (mindmap_id, digest, content)
    SELECT id, ?, ? FROM mindmaps WHERE id = ? AND save_token = ?
    ON CONFLICT(mindmap_id, digest) DO NOTHING
  `).bind(digest, content, id, token));
}

export function writeDocumentStorage(
  db: DbClient,
  id: string,
  token: string,
  revision: number,
  packed: PackedDocument,
): D1PreparedStatement[] {
  if (packed.blob) {
    return [
      upsertMindmapContentBlobStatement(db, id, token, packed.blob, "save_token"),
      upsertMindmapBlobRefStatement(db, id, token, "mindmap", "head", packed.blob.sha256, "save_token"),
      upsertMindmapBlobRefStatement(db, id, token, "revision", String(revision), packed.blob.sha256, "save_token"),
    ];
  }
  return [
    deleteMindmapBlobRefStatement(db, id, token, "mindmap", "head", "save_token"),
    ...writeBlocks(db, id, token, packed.blocks),
  ];
}

export function pruneRevisionsStatements(
  db: DbClient,
  id: string,
  token: string,
  maxRevisions = 20,
): D1PreparedStatement[] {
  return [
    // Protect both named milestones AND any revision pinned by an active public share link from automatic eviction.
    db.prepare(`
      DELETE FROM mindmap_revisions
      WHERE mindmap_id = ? AND is_milestone = 0
        AND revision != COALESCE((SELECT public_pinned_revision FROM mindmaps WHERE id = ? AND public_view_grant IS NOT NULL AND deleted_at IS NULL), -1)
        AND revision NOT IN (
          SELECT revision FROM mindmap_revisions WHERE mindmap_id = ? AND is_milestone = 0 ORDER BY revision DESC LIMIT ?
        )
        AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND save_token = ?)
    `).bind(id, id, id, maxRevisions, id, token),
    ...pruneBlocks(db, id, token),
  ];
}

export function pruneBlocks(db: DbClient, id: string, token: string): D1PreparedStatement[] {
  return [
    db.prepare(`
      DELETE FROM content_blob_refs
      WHERE resource_id = ? AND ref_kind = 'revision'
        AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND save_token = ?)
        AND CAST(ref_key AS INTEGER) NOT IN (
          SELECT revision FROM mindmap_revisions WHERE mindmap_id = ?
        )
    `).bind(id, id, token, id),
    db.prepare(`
      DELETE FROM mindmap_document_blocks WHERE mindmap_id = ?
        AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND save_token = ?)
        AND digest NOT IN (
          SELECT part.value FROM mindmap_revisions AS rev,
            json_each(CASE WHEN substr(rev.document, 1, 1) = '[' THEN rev.document ELSE '[]' END) AS part
          WHERE rev.mindmap_id = ?
        )
        AND digest NOT IN (
          SELECT part.value FROM mindmaps AS m,
            json_each(CASE WHEN substr(m.document, 1, 1) = '[' THEN m.document ELSE '[]' END) AS part
          WHERE m.id = ?
        )
    `).bind(id, id, token, id, id),
  ];
}
