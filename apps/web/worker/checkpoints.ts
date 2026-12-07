import { MAP_ID, MAX_CHECKPOINT_B64, type LiveCheckpoint } from "../src/drafts/shared.js";
import {
  base64ToUint8Array,
  prepareContentBlob,
  readContentBlobBytes,
  uint8ArrayToBase64,
  upsertMindmapContentBlobStatement,
  type PreparedBlob,
} from "./content-storage.js";
import type { DbClient } from "./db-session.js";
import { HttpError } from "./http.js";
import { mapAccessSql } from "./permissions.js";

const BLOCK = 384 * 1024;

export type PreparedCheckpoint =
  | { mode: "blob"; room: string; cursor: number; blob: PreparedBlob }
  | { mode: "parts"; room: string; cursor: number; snapshot: string };

export function parseCheckpoint(value: unknown): LiveCheckpoint {
  const data = value as Partial<LiveCheckpoint> | null;
  if (!data || typeof data.room !== "string" || !MAP_ID.test(data.room) || typeof data.cursor !== "number" || !Number.isSafeInteger(data.cursor) || data.cursor < 0 || typeof data.snapshot !== "string" || !data.snapshot.length) throw new HttpError(422, "协作快照格式无效。");
  if (data.snapshot.length > MAX_CHECKPOINT_B64) throw new HttpError(413, "协作快照超过大小限制。");
  if (data.snapshot.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data.snapshot)) throw new HttpError(422, "协作快照编码无效。");
  return { room: data.room, snapshot: data.snapshot, cursor: data.cursor };
}

/**
 * Decodes the Base64 Loro snapshot to raw binary (eliminating 33% Base64 overhead) and
 * compresses it for R2 / RowID `content_blobs`. Falls back to legacy `mindmap_live_parts`
 * only if incompressible and > `MAX_D1_BLOB_BYTES` without R2 bound.
 */
export async function prepareCheckpoint(env: Env, checkpoint?: LiveCheckpoint): Promise<PreparedCheckpoint | undefined> {
  if (!checkpoint) return undefined;
  const rawBytes = base64ToUint8Array(checkpoint.snapshot);
  const blob = await prepareContentBlob(env, rawBytes);
  if (blob) {
    return { mode: "blob", room: checkpoint.room, cursor: checkpoint.cursor, blob };
  }
  return { mode: "parts", room: checkpoint.room, cursor: checkpoint.cursor, snapshot: checkpoint.snapshot };
}

export function replaceCheckpoint(db: DbClient, id: string, token: string, prepared?: PreparedCheckpoint) {
  const statements: D1PreparedStatement[] = [
    db.prepare(`DELETE FROM mindmap_live_parts WHERE mindmap_id = ? AND EXISTS (
      SELECT 1 FROM mindmaps WHERE id = ? AND checkpoint_token = ?)`).bind(id, id, token),
    db.prepare(`DELETE FROM content_blob_refs WHERE resource_id = ? AND ref_kind = 'checkpoint' AND EXISTS (
      SELECT 1 FROM mindmaps WHERE id = ? AND checkpoint_token = ?)`).bind(id, id, token),
  ];
  if (prepared?.mode === "blob") {
    statements.push(
      upsertMindmapContentBlobStatement(db, id, token, prepared.blob, "checkpoint_token"),
      db.prepare(`
        INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
        SELECT id, 'checkpoint', CAST(revision AS TEXT), ?
        FROM mindmaps WHERE id = ? AND checkpoint_token = ?
        ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256
      `).bind(prepared.blob.sha256, id, token),
    );
  } else if (prepared?.mode === "parts") {
    for (let offset = 0; offset < prepared.snapshot.length; offset += BLOCK) {
      statements.push(db.prepare(`INSERT INTO mindmap_live_parts (mindmap_id, part, token, room, cursor, payload, revision)
        SELECT id, ?, ?, ?, ?, ?, revision FROM mindmaps WHERE id = ? AND checkpoint_token = ?`)
        .bind(offset / BLOCK, token, prepared.room, prepared.cursor, prepared.snapshot.slice(offset, offset + BLOCK), id, token));
    }
  }
  return statements;
}

export function checkpointQuery(db: DbClient, subject: string, id: string) {
  return db.prepare(`SELECT part.room, part.cursor, part.payload FROM mindmap_live_parts AS part
    JOIN mindmaps m ON m.id = part.mindmap_id AND m.checkpoint_token = part.token AND m.revision = part.revision
    WHERE m.id = ? AND ${mapAccessSql()} ORDER BY part.part`).bind(id, subject, subject, subject, subject);
}

export function assembleCheckpoint(rows: { room: string; cursor: number; payload: string }[]): LiveCheckpoint | null {
  return rows.length ? { room: rows[0].room, cursor: rows[0].cursor, snapshot: rows.map((row) => row.payload).join("") } : null;
}

export interface LiveHeadCheckpointMeta {
  liveRoom: string | null;
  liveCursor: number | null;
  liveCheckpointSha: string | null;
}

export async function resolveCheckpoint(
  env: Env,
  db: DbClient,
  meta: LiveHeadCheckpointMeta,
  legacyParts: { room: string; cursor: number; payload: string }[],
): Promise<LiveCheckpoint | null> {
  if (meta.liveRoom && meta.liveCheckpointSha) {
    const bytes = await readContentBlobBytes(env, db, meta.liveCheckpointSha);
    return {
      room: meta.liveRoom,
      cursor: meta.liveCursor ?? 0,
      snapshot: uint8ArrayToBase64(bytes),
    };
  }
  return assembleCheckpoint(legacyParts);
}

