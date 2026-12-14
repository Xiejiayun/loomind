import { safeParseMindmapDocument, validateDocumentInvariants } from "@mindmap/core/model";
import { DRAFT_LIMIT, DRAFT_SIZE_ERROR, LIVE_HEADER, LIVE_KNOWN_HEADER, MAP_ID, MAX_CHECKPOINT_B64, OWNER_HEADER, mapTitle, type CloudDraft, type MindmapSummary } from "../src/drafts/shared.js";
import { checkpointQuery, parseCheckpoint, prepareCheckpoint, replaceCheckpoint, resolveCheckpoint } from "./checkpoints.js";
import { pruneOrphanContentBlobs, upsertContentBlobStatement } from "./content-storage.js";
import { getRawDatabase } from "./db-session.js";
import { HttpError, json, readJson, requireOrigin, securityHeaders } from "./http.js";
import { packDocument, pruneRevisionsStatements, unpackDocument, writeDocumentStorage } from "./document-storage.js";
import { syncKnowledgeIndex } from "./knowledge.js";
import {
  accessibleMindmapsListSql,
  activeLiveRoomSql,
  database,
  mapAccessSql,
  mindmapPermission,
  visibleLiveMindmapQuery,
  visibleMindmap,
  workspaceRole,
  type Access,
} from "./permissions.js";
import { invalidatePublicLinkKv, syncPublicLinkKv } from "./public-links.js";
import { knownRevision, snapshotResponse } from "./snapshot-response.js";
import type { RequestMetrics } from "./metrics.js";
import { assertCompatibleDocumentWrite } from "./document-compatibility.js";
import { recordActivity } from "./activity.js";

const workspaceHeader = "X-Loomind-Workspace";
const MAX_REVISIONS_PER_MAP = 20;
const MAX_LISTED_MAPS = 500;
type ListedMindmap = Omit<MindmapSummary, "shared"> & { workspaceId: string | null; access: Access; shared?: number | boolean };

export interface StoredRevisionSummary {
  revision: number;
  title: string;
  savedBy: string;
  savedByEmail?: string | null;
  createdAt: string;
  milestoneName?: string | null;
  isMilestone?: boolean;
}

const revisionsEmailColumnCache = new WeakMap<object, boolean>();
const SUBJECT_EMAIL_QUERY_BATCH = 40;

async function hasRevisionSavedByEmailColumn(env: Env, db: ReturnType<typeof database>): Promise<boolean> {
  const cacheKey = (getRawDatabase(env) ?? db) as unknown as object;
  const cached = revisionsEmailColumnCache.get(cacheKey);
  if (cached !== undefined) return cached;
  try {
    const { results } = await db.prepare("PRAGMA table_info(mindmap_revisions)").all<{ name: string }>();
    const hasCol = results.some((col) => col.name === "saved_by_email");
    revisionsEmailColumnCache.set(cacheKey, hasCol);
    return hasCol;
  } catch {
    return false;
  }
}

async function resolveSubjectEmailMap(
  db: ReturnType<typeof database>,
  mapId: string,
  subjects: readonly string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  const unique = Array.from(new Set(subjects.filter(Boolean)));
  if (unique.length === 0) return map;
  try {
    const chunks: string[][] = [];
    for (let i = 0; i < unique.length; i += SUBJECT_EMAIL_QUERY_BATCH) {
      chunks.push(unique.slice(i, i + SUBJECT_EMAIL_QUERY_BATCH));
    }
    const chunkResults = await Promise.all(
      chunks.map(async (chunk) => {
        const placeholders = chunk.map(() => "?").join(", ");
        const { results } = await db.prepare(`
          SELECT subject, email FROM mindmap_members WHERE mindmap_id = ? AND email IS NOT NULL AND subject IN (${placeholders})
          UNION
          SELECT wm.subject, wm.email FROM workspace_members wm
          JOIN mindmaps m ON m.workspace_id = wm.workspace_id
          WHERE m.id = ? AND wm.email IS NOT NULL AND wm.subject IN (${placeholders})
        `).bind(mapId, ...chunk, mapId, ...chunk).all<{ subject: string; email: string }>();
        return results;
      }),
    );
    for (const results of chunkResults) {
      for (const row of results) {
        if (row.subject && row.email) map.set(row.subject, row.email);
      }
    }
  } catch {
    // Best-effort fallback lookup; never break revision history reads.
  }
  return map;
}

export interface TrashedMindmapSummary {
  id: string;
  title: string;
  revision: number;
  updatedAt: string;
  deletedAt: string;
  workspaceId: string | null;
}

export async function handleDraft(
  request: Request,
  env: Env,
  subject: string | undefined,
  id?: string,
  metrics?: RequestMetrics,
  ctx?: Pick<ExecutionContext, "waitUntil">,
  actorEmail?: string,
) {
  const allowed = id ? "GET, PUT, DELETE" : "GET";
  if (!allowed.split(", ").includes(request.method)) return json({ error: "请求方法不支持。" }, 405, [], { Allow: allowed });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  // This header only detects a stale browser account; every permission decision uses the signed session subject.
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  if (request.method !== "GET") requireOrigin(request, env);
  const db = database(env);
  if (id && !MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");

  if (!id) {
    const rows = await db.prepare(accessibleMindmapsListSql).bind(subject, MAX_LISTED_MAPS).all<ListedMindmap>();
    return json(rows.results.map((row) => ({ ...row, shared: Boolean(row.shared) })));
  }

  if (request.method === "GET") {
    if (request.headers.has(LIVE_HEADER)) {
      const knownRaw = request.headers.get(LIVE_KNOWN_HEADER) ?? "";
      const knownMatch = /^([1-9]\d{0,14}):([A-Za-z0-9-]+)$/.exec(knownRaw);
      if (knownMatch && MAP_ID.test(knownMatch[2])) {
        const knownRev = Number(knownMatch[1]);
        const knownRoom = knownMatch[2];
        const check = await db.prepare(`
          SELECT m.revision, (${activeLiveRoomSql}) AS room
          FROM mindmaps m
          WHERE m.id = ? AND m.deleted_at IS NULL AND ${mapAccessSql()}
        `).bind(id, subject, subject, subject, subject).first<{ revision: number; room: string | null }>();
        if (!check) return json({ revision: 0, document: null });
        if (check.revision === knownRev && check.room === knownRoom) {
          metrics?.version(check.revision);
          return new Response(null, { status: 304, headers: securityHeaders({ "Cache-Control": "no-store", ETag: `"${check.revision}"` }) });
        }
      }
      const [head, parts] = await db.batch([visibleLiveMindmapQuery(db, subject, id), checkpointQuery(db, subject, id)]);
      const row = head.results[0] as {
        revision: number;
        document: string;
        liveRoom: string | null;
        liveCursor: number | null;
        liveCheckpointSha: string | null;
      } | undefined;
      if (row) metrics?.version(row.revision);
      if (!row) return json({ revision: 0, document: null });
      const [document, checkpoint] = await Promise.all([
        unpackDocument(env, db, id, row.document),
        resolveCheckpoint(env, db, row, parts.results as { room: string; cursor: number; payload: string }[]),
      ]);
      return json({ revision: row.revision, document, checkpoint });
    }
    const known = knownRevision(request);
    const row = await visibleMindmap(db, subject, id, known);
    // Unknown and inaccessible IDs are indistinguishable to the existing create-on-first-save client.
    return row ? snapshotResponse(env, db, id, row, known) : json({ revision: 0, document: null } satisfies CloudDraft);
  }

  if (request.method === "DELETE") {
    const trash = new URL(request.url).searchParams.get("trash") === "true";
    if (trash) {
      const [soft, _presence] = await db.batch([
        db.prepare(`UPDATE mindmaps SET deleted_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), deleted_by = ?
          WHERE id = ? AND owner = ? AND deleted_at IS NULL`).bind(subject, id, subject),
        db.prepare("DELETE FROM mindmap_presence WHERE mindmap_id = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, subject),
      ]);
      if (!soft.meta.changes) throw new HttpError(404, "导图不存在或无权删除。");
      await invalidatePublicLinkKv(env, id);
      return json({ deleted: true, trashed: true });
    }
    const results = await db.batch([
      db.prepare("DELETE FROM mindmap_ai_messages WHERE mindmap_id = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, subject),
      db.prepare("DELETE FROM mindmap_crdt_updates WHERE mindmap_id = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, subject),
      db.prepare("DELETE FROM mindmap_presence WHERE mindmap_id = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, subject),
      db.prepare("DELETE FROM mindmap_revisions WHERE mindmap_id = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, subject),
      db.prepare("DELETE FROM share_invites WHERE type = 'mindmap' AND resource_id = ? AND created_by = ?").bind(id, subject),
      db.prepare("DELETE FROM direct_invites WHERE type = 'mindmap' AND resource_id = ? AND inviter_subject = ?").bind(id, subject),
      db.prepare("DELETE FROM mindmap_topic_index WHERE mindmap_id = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, subject),
      db.prepare("DELETE FROM mindmap_cross_links WHERE (source_map_id = ? OR target_map_id = ?) AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, id, subject),
      db.prepare("DELETE FROM content_blob_refs WHERE resource_id = ? AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND owner = ?)").bind(id, id, subject),
      db.prepare("DELETE FROM mindmaps WHERE id = ? AND owner = ?").bind(id, subject),
    ]);
    if (!results[results.length - 1].meta.changes) throw new HttpError(404, "导图不存在或无权删除。");
    await Promise.all([
      invalidatePublicLinkKv(env, id),
      db.prepare("DELETE FROM mindmap_topic_embeddings WHERE mindmap_id = ?").bind(id).run().catch(() => {}),
      pruneOrphanContentBlobs(env, db, { minAgeMs: 0, limit: 32, includeR2: false }).catch(() => {}),
    ]);
    return json({ deleted: true });
  }

  const match = /^"(0|[1-9]\d{0,14})"$/.exec(request.headers.get("If-Match") ?? "");
  if (!match) throw new HttpError(428, "请先读取云端版本。");
  const revision = Number(match[1]);
  const requestedWorkspace = request.headers.get(workspaceHeader);
  if (requestedWorkspace !== null && (!MAP_ID.test(requestedWorkspace) || revision !== 0)) {
    throw new HttpError(400, "仅新建导图时可指定有效的工作空间 ID。");
  }
  if (requestedWorkspace !== null) {
    const role = await workspaceRole(db, subject, requestedWorkspace);
    if (role !== "owner" && role !== "editor") throw new HttpError(403, "没有在该工作空间新建导图的权限。");
  }
  const live = request.headers.get(LIVE_HEADER);
  if (live !== null && live !== "1" && live !== "seed") throw new HttpError(400, "协作快照请求无效。");
  const input = await readJson(request, live ? DRAFT_LIMIT + MAX_CHECKPOINT_B64 + 1024 : DRAFT_LIMIT, DRAFT_SIZE_ERROR);
  const checkpoint = live ? parseCheckpoint((input as { checkpoint?: unknown } | null)?.checkpoint) : undefined;
  const token = crypto.randomUUID();
  if ((revision === 0 || live === "seed") && checkpoint && checkpoint.cursor !== 0) throw new HttpError(422, "初始协作快照的游标必须为零。");
  if (live === "seed" && checkpoint) {
    await assertCompatibleDocumentWrite(request, env, db, subject, id, revision);
    const preparedCheckpoint = await prepareCheckpoint(env, checkpoint);
    if (!preparedCheckpoint) throw new HttpError(422, "协作快照格式无效。");
    const liveSha = preparedCheckpoint.mode === "blob" ? preparedCheckpoint.blob.sha256 : null;
    const [claimed] = await db.batch([
      db.prepare(`
        UPDATE mindmaps AS m
        SET checkpoint_token = ?, live_room = ?, live_cursor = ?, live_checkpoint_sha = ?
        WHERE m.id = ? AND m.revision = ? AND ${mapAccessSql(true)}
          AND NOT EXISTS (
            SELECT 1 FROM content_blob_refs ref
            WHERE ref.resource_id = m.id AND ref.ref_kind = 'checkpoint' AND ref.ref_key = CAST(m.revision AS TEXT)
          )
          AND NOT EXISTS (SELECT 1 FROM mindmap_live_parts WHERE mindmap_id = m.id AND part = 0 AND revision = m.revision)
      `).bind(token, preparedCheckpoint.room, preparedCheckpoint.cursor, liveSha, id, revision, subject, subject, subject, subject),
      ...replaceCheckpoint(db, id, token, preparedCheckpoint),
    ]);
    if (!claimed.meta.changes) {
      if (preparedCheckpoint.mode === "blob" && preparedCheckpoint.blob.storageBackend === "r2") {
        await db.batch([upsertContentBlobStatement(db, preparedCheckpoint.blob)]).catch(() => {});
      }
      if (revision !== 0) {
        const permit = await mindmapPermission(db, subject, id);
        if (permit && permit.access !== "owner" && permit.access !== "editor") {
          throw new HttpError(403, "没有编辑该导图的权限。");
        }
      }
      throw new HttpError(409, "请重新读取协作快照。");
    }
    return json({ revision, room: preparedCheckpoint.room });
  }
  let document: string;
  let title: string;
  let parsedDoc: import("@mindmap/core/model").MindmapDocument;
  try {
    const parsed = safeParseMindmapDocument(input);
    if (!parsed.success || validateDocumentInvariants(parsed.data).length) throw new HttpError(422, "导图格式无效，未写入云端。");
    parsedDoc = parsed.data;
    document = JSON.stringify(parsed.data);
    title = mapTitle(parsed.data);
  } catch (error) {
    if (error instanceof RangeError) throw new HttpError(422, "导图层级过深，未写入云端。");
    throw error;
  }

  await assertCompatibleDocumentWrite(request, env, db, subject, id, revision, parsedDoc.sheets);
  const [preparedCheckpoint, packed, writeSavedByEmail] = await Promise.all([
    prepareCheckpoint(env, checkpoint),
    packDocument(env, document, title, parsedDoc),
    actorEmail ? hasRevisionSavedByEmailColumn(env, db) : Promise.resolve(false),
  ]);
  const { stored, indexTitle, bytes } = packed;
  const liveRoom = preparedCheckpoint?.room ?? null;
  const liveCursor = preparedCheckpoint?.cursor ?? null;
  const liveCheckpointSha = preparedCheckpoint?.mode === "blob" ? preparedCheckpoint.blob.sha256 : null;
  metrics?.document(bytes);
  const nextRevision = revision + 1;
  const hasPublicLinkCheck = Boolean(env.PUBLIC_LINKS_KV) && revision > 0;
  let save: D1PreparedStatement;
  if (revision === 0 && requestedWorkspace !== null) {
    save = db.prepare(`
      INSERT INTO mindmaps (id, owner, title, revision, document, save_token, checkpoint_token, workspace_id, content_bytes, live_room, live_cursor, live_checkpoint_sha)
      SELECT ?, ?, ?, 1, ?, ?, ?, w.id, ?, ?, ?, ?
      FROM workspaces w
      LEFT JOIN workspace_members wm ON wm.workspace_id = w.id AND wm.subject = ?
      WHERE w.id = ? AND (w.owner = ? OR wm.role = 'editor')
      ON CONFLICT(id) DO NOTHING
    `).bind(id, subject, indexTitle, stored, token, token, bytes, liveRoom, liveCursor, liveCheckpointSha, subject, requestedWorkspace, subject);
  } else if (revision === 0) {
    save = db.prepare(`
      INSERT INTO mindmaps (id, owner, title, revision, document, save_token, checkpoint_token, content_bytes, live_room, live_cursor, live_checkpoint_sha)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING
    `).bind(id, subject, indexTitle, stored, token, token, bytes, liveRoom, liveCursor, liveCheckpointSha);
  } else {
    save = db.prepare(`
      UPDATE mindmaps AS m
      SET document = ?, title = ?, save_token = ?, checkpoint_token = ?, content_bytes = ?,
        live_room = ?, live_cursor = ?, live_checkpoint_sha = ?, revision = revision + 1,
        updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE m.id = ? AND m.revision = ? AND ${mapAccessSql(true)} AND (? IS NULL OR (
        (
          m.live_room = ? AND m.live_checkpoint_sha IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM content_blob_refs ref
            WHERE ref.resource_id = m.id AND ref.ref_kind = 'checkpoint'
              AND ref.ref_key = CAST(m.revision AS TEXT) AND ref.sha256 = m.live_checkpoint_sha
          )
          AND (? <= COALESCE(m.live_cursor, 0) OR EXISTS (
            SELECT 1 FROM mindmap_crdt_updates u WHERE u.mindmap_id = m.id AND u.room = m.live_room AND u.seq >= ?
          ))
        )
        OR EXISTS (
          SELECT 1 FROM mindmap_live_parts part
          WHERE part.mindmap_id = m.id AND part.part = 0 AND part.revision = m.revision AND part.room = ?
            AND (? <= part.cursor OR EXISTS (
              SELECT 1 FROM mindmap_crdt_updates u WHERE u.mindmap_id = m.id AND u.room = part.room AND u.seq >= ?
            ))
        )
      ))
    `).bind(
      stored, indexTitle, token, token, bytes, liveRoom, liveCursor, liveCheckpointSha,
      id, revision, subject, subject, subject, subject,
      checkpoint?.room ?? null,
      checkpoint?.room ?? null, checkpoint?.cursor ?? 0, checkpoint?.cursor ?? 0,
      checkpoint?.room ?? null, checkpoint?.cursor ?? 0, checkpoint?.cursor ?? 0,
    );
  }
  const revisionInsertStmt = writeSavedByEmail
    ? db.prepare(`INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, saved_by_email)
        SELECT id, revision, title, document, ?, ? FROM mindmaps WHERE id = ? AND save_token = ?`).bind(subject, actorEmail!, id, token)
    : db.prepare(`INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
        SELECT id, revision, title, document, ? FROM mindmaps WHERE id = ? AND save_token = ?`).bind(subject, id, token);
  // Only the successful compare-and-swap sets this token; a stale writer changes nothing in the batch.
  const batchStatements: D1PreparedStatement[] = [
    save,
    ...writeDocumentStorage(db, id, token, nextRevision, packed),
    ...replaceCheckpoint(db, id, token, preparedCheckpoint),
    revisionInsertStmt,
    // Retire CRDT updates belonging to superseded rooms so old rooms never leak storage.
    ...(revision > 0 ? [
      db.prepare(`
        DELETE FROM mindmap_crdt_updates
        WHERE mindmap_id = ? AND room IS NOT NULL AND (? IS NULL OR room != ?)
          AND EXISTS (SELECT 1 FROM mindmaps WHERE id = ? AND save_token = ?)
      `).bind(id, liveRoom, liveRoom, id, token),
    ] : []),
    ...(nextRevision > MAX_REVISIONS_PER_MAP ? pruneRevisionsStatements(db, id, token, MAX_REVISIONS_PER_MAP) : []),
    ...(hasPublicLinkCheck
      ? [db.prepare("SELECT 1 AS hasLink FROM mindmaps WHERE id = ? AND save_token = ? AND public_view_grant IS NOT NULL").bind(id, token)]
      : []),
  ];
  const batchResults = await db.batch(batchStatements);
  const result = batchResults[0];
  if (!result.meta.changes) {
    // Register any freshly uploaded R2 blobs into `content_blobs` (0 refs) so scheduled GC can sweep them after the grace period.
    const orphanBlobs = [
      ...(packed.blob?.storageBackend === "r2" ? [packed.blob] : []),
      ...(packed.assetBlobs?.filter((b) => b.storageBackend === "r2") ?? []),
      ...(preparedCheckpoint?.mode === "blob" && preparedCheckpoint.blob.storageBackend === "r2" ? [preparedCheckpoint.blob] : []),
    ];
    if (orphanBlobs.length > 0) {
      await db.batch(orphanBlobs.map((b) => upsertContentBlobStatement(db, b))).catch(() => {});
    }
    if (revision !== 0) {
      const permit = await mindmapPermission(db, subject, id);
      if (permit && permit.access !== "owner" && permit.access !== "editor") {
        throw new HttpError(403, "没有编辑该导图的权限。");
      }
    }
    throw new HttpError(409, "另一处已修改云端草稿，未覆盖任何云端内容。");
  }
  const shouldSyncPublicLinkKv = hasPublicLinkCheck && (batchResults[batchResults.length - 1]?.results?.length ?? 0) > 0;
  const backgroundTasks = (targetDb: typeof db) => Promise.all([
    syncKnowledgeIndex(targetDb, id, parsedDoc, { revision: nextRevision, saveToken: token }).catch(() => console.warn(JSON.stringify({ event: "knowledge_index_pending" }))),
    ...(nextRevision > MAX_REVISIONS_PER_MAP ? [pruneOrphanContentBlobs(env, targetDb, { minAgeMs: 0, limit: 16, includeR2: false }).catch(() => {})] : []),
  ]);
  if (ctx) {
    if (shouldSyncPublicLinkKv) await syncPublicLinkKv(env, db, id);
    const rawDb = getRawDatabase(env) ?? db;
    ctx.waitUntil(backgroundTasks(rawDb).catch(() => {}));
  } else {
    await Promise.all([
      ...(shouldSyncPublicLinkKv ? [syncPublicLinkKv(env, db, id)] : []),
      backgroundTasks(db),
    ]);
  }
  metrics?.version(nextRevision);
  return json(
    { revision: nextRevision, ...(checkpoint && { room: checkpoint.room }) },
    200,
    [],
    {
      "X-Loomind-Document-Bytes": String(bytes),
      "X-Loomind-Document-Limit": String(DRAFT_LIMIT),
    },
  );
}

export async function handleTrash(request: Request, env: Env, subject: string | undefined) {
  if (request.method !== "GET" && request.method !== "DELETE") {
    return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET, DELETE" });
  }
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  const db = database(env);
  if (request.method === "DELETE") {
    requireOrigin(request, env);
    // Deleting mindmap_topic_index fires the External Content FTS5 AFTER DELETE trigger (O(K_map), never full-scan).
    const results = await db.batch([
      db.prepare("DELETE FROM mindmap_ai_messages WHERE mindmap_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject),
      db.prepare("DELETE FROM mindmap_crdt_updates WHERE mindmap_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject),
      db.prepare("DELETE FROM mindmap_presence WHERE mindmap_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject),
      db.prepare("DELETE FROM mindmap_revisions WHERE mindmap_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject),
      db.prepare("DELETE FROM share_invites WHERE type = 'mindmap' AND created_by = ? AND resource_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject, subject),
      db.prepare("DELETE FROM direct_invites WHERE type = 'mindmap' AND inviter_subject = ? AND resource_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject, subject),
      db.prepare("DELETE FROM mindmap_topic_index WHERE mindmap_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject),
      db.prepare("DELETE FROM mindmap_cross_links WHERE source_map_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL) OR target_map_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject, subject),
      db.prepare("DELETE FROM content_blob_refs WHERE resource_id IN (SELECT id FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL)").bind(subject),
      db.prepare("DELETE FROM mindmaps WHERE owner = ? AND deleted_at IS NOT NULL RETURNING id").bind(subject),
    ]);
    const deletedRows = (results[results.length - 1].results as Array<{ id: string }>) ?? [];
    if (deletedRows.length > 0) {
      await Promise.all([
        ...deletedRows.map((row) => invalidatePublicLinkKv(env, row.id)),
        ...deletedRows.map((row) => db.prepare("DELETE FROM mindmap_topic_embeddings WHERE mindmap_id = ?").bind(row.id).run().catch(() => {})),
        pruneOrphanContentBlobs(env, db, { minAgeMs: 0, limit: 64, includeR2: false }).catch(() => {}),
      ]);
    }
    return json({ deleted: deletedRows.length });
  }
  const { results } = await db.prepare(`
    SELECT id, title, revision, updated_at AS updatedAt, deleted_at AS deletedAt, workspace_id AS workspaceId
    FROM mindmaps
    WHERE owner = ? AND deleted_at IS NOT NULL
    ORDER BY deleted_at DESC, id
    LIMIT 200
  `).bind(subject).all<TrashedMindmapSummary>();
  return json(results);
}

export async function handleRestore(request: Request, env: Env, subject: string | undefined, id: string, actorEmail?: string) {
  if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  requireOrigin(request, env);
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);
  let asCopy = false;
  if (request.headers.get("content-type")?.includes("application/json")) {
    const body = await readJson(request, 2048, "请求体过大。").catch(() => null);
    if (body && typeof body === "object" && (body as { asCopy?: unknown }).asCopy === true) {
      asCopy = true;
    }
  }

  if (!asCopy) {
    const restored = await db.prepare(`
      UPDATE mindmaps
      SET deleted_at = NULL, deleted_by = NULL, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE id = ? AND owner = ? AND deleted_at IS NOT NULL
      RETURNING title, workspace_id AS workspaceId, public_view_grant AS publicViewGrant
    `).bind(id, subject).first<{ title: string; workspaceId: string | null; publicViewGrant: string | null }>();
    if (!restored) throw new HttpError(404, "回收站中未找到该导图或无权恢复。");
    await Promise.all([
      ...(restored.publicViewGrant ? [syncPublicLinkKv(env, db, id)] : []),
      recordActivity(db, {
        workspaceId: restored.workspaceId,
        mindmapId: id,
        actorSub: subject,
        actorEmail: actorEmail?.trim().toLowerCase() ?? null,
        action: "map_restored",
        targetName: restored.title,
      }),
    ]);
    return json({ restored: true, id, asCopy: false });
  }

  const row = await db.prepare(`
    SELECT title, document, workspace_id AS workspaceId
    FROM mindmaps
    WHERE id = ? AND owner = ? AND deleted_at IS NOT NULL
  `).bind(id, subject).first<{ title: string; document: string; workspaceId: string | null }>();
  if (!row) throw new HttpError(404, "回收站中未找到该导图或无权恢复。");

  const doc = await unpackDocument(env, db, id, row.document);
  const newId = crypto.randomUUID();
  const copyTitle = `${row.title} (Copy)`.slice(0, 120);
  const [packed, targetWorkspace, writeSavedByEmail] = await Promise.all([
    packDocument(env, JSON.stringify(doc), copyTitle, doc),
    row.workspaceId
      ? workspaceRole(db, subject, row.workspaceId).then((role) => (role === "owner" || role === "editor" ? row.workspaceId : null))
      : Promise.resolve(null),
    actorEmail ? hasRevisionSavedByEmailColumn(env, db) : Promise.resolve(false),
  ]);
  const token = crypto.randomUUID();
  const revInsert = writeSavedByEmail
    ? db.prepare(`INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, saved_by_email)
        VALUES (?, 1, ?, ?, ?, ?)`).bind(newId, packed.indexTitle, packed.stored, subject, actorEmail!)
    : db.prepare(`INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
        VALUES (?, 1, ?, ?, ?)`).bind(newId, packed.indexTitle, packed.stored, subject);
  await db.batch([
    db.prepare(`INSERT INTO mindmaps (id, owner, title, revision, document, save_token, checkpoint_token, workspace_id, content_bytes)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)`).bind(newId, subject, packed.indexTitle, packed.stored, token, token, targetWorkspace, packed.bytes),
    ...writeDocumentStorage(db, newId, token, 1, packed),
    revInsert,
  ]);
  await Promise.all([
    syncKnowledgeIndex(db, newId, doc, { revision: 1, saveToken: token }).catch(() => console.warn(JSON.stringify({ event: "knowledge_index_pending" }))),
    recordActivity(db, {
      workspaceId: targetWorkspace,
      mindmapId: newId,
      actorSub: subject,
      actorEmail: actorEmail?.trim().toLowerCase() ?? null,
      action: "map_restored",
      targetName: packed.indexTitle,
      detail: { asCopy: true, sourceMapId: id },
    }),
  ]);
  return json({ restored: true, id: newId, title: packed.indexTitle, workspaceId: targetWorkspace, asCopy: true }, 201);
}

export async function handleMilestone(
  request: Request,
  env: Env,
  subject: string | undefined,
  id: string,
  revParam: string,
  actorEmail?: string,
) {
  if (request.method !== "POST") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "POST" });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  requireOrigin(request, env);
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");
  if (!/^[1-9]\d{0,14}$/.test(revParam)) throw new HttpError(400, "版本号无效。");

  const body = await readJson(request, 2048, "请求体过大。");
  const rawName = body && typeof body === "object" && typeof (body as { name?: unknown }).name === "string"
    ? (body as { name: string }).name.trim().slice(0, 80)
    : "";
  const isMilestone = rawName.length > 0 ? 1 : 0;
  const db = database(env);
  const revision = Number(revParam);
  const res = await db.prepare(`
    UPDATE mindmap_revisions
    SET milestone_name = ?, is_milestone = ?
    WHERE mindmap_id = ? AND revision = ? AND EXISTS (
      SELECT 1 FROM mindmaps m WHERE m.id = mindmap_id AND ${mapAccessSql(true)}
    )
  `).bind(rawName || null, isMilestone, id, revision, subject, subject, subject, subject).run();
  if (!res.meta.changes) throw new HttpError(404, "导图或历史版本不可用，或无权标记里程碑。");
  if (isMilestone) {
    const mapMeta = await db.prepare("SELECT title, workspace_id AS workspaceId FROM mindmaps WHERE id = ?")
      .bind(id).first<{ title: string; workspaceId: string | null }>().catch(() => null);
    await recordActivity(db, {
      workspaceId: mapMeta?.workspaceId ?? null,
      mindmapId: id,
      actorSub: subject,
      actorEmail: actorEmail?.trim().toLowerCase() ?? null,
      action: "milestone_created",
      targetName: rawName,
      detail: { revision, mapTitle: mapMeta?.title ?? null },
    });
  }
  return json({ revision, milestoneName: rawName || null, isMilestone: Boolean(isMilestone) });
}

export async function handleRevisions(
  request: Request,
  env: Env,
  subject: string | undefined,
  id: string,
  revParam?: string,
) {
  if (request.method !== "GET") return json({ error: "请求方法不支持。" }, 405, [], { Allow: "GET" });
  if (!subject) throw new HttpError(401, "登录已过期，请重新登录后同步。");
  if (request.headers.get(OWNER_HEADER) !== subject) throw new HttpError(403, "账号已切换，请刷新页面后重试。");
  if (!MAP_ID.test(id)) throw new HttpError(400, "导图 ID 无效。");

  const db = database(env);
  if (revParam && !/^[1-9]\d{0,14}$/.test(revParam)) throw new HttpError(400, "版本号无效。");
  const hasEmailCol = await hasRevisionSavedByEmailColumn(env, db);
  const { results } = await db.prepare(`
    WITH visible AS (
      SELECT m.id, m.revision, m.title, m.owner AS savedBy, m.updated_at AS createdAt ${revParam ? ", m.document" : ""}
      FROM mindmaps m WHERE m.id = ? AND ${mapAccessSql()}
    ), versions AS (
      SELECT r.revision, r.title, r.saved_by AS savedBy, ${hasEmailCol ? "r.saved_by_email" : "NULL"} AS savedByEmail, r.created_at AS createdAt,
        r.milestone_name AS milestoneName, r.is_milestone AS isMilestone ${revParam ? ", r.document" : ""}
      FROM mindmap_revisions r JOIN visible m ON m.id = r.mindmap_id
      UNION ALL
      SELECT m.revision, m.title, m.savedBy, NULL AS savedByEmail, m.createdAt,
        NULL AS milestoneName, 0 AS isMilestone ${revParam ? ", m.document" : ""}
      FROM visible m WHERE NOT EXISTS (SELECT 1 FROM mindmap_revisions r WHERE r.mindmap_id = m.id AND r.revision = m.revision)
    )
    SELECT * FROM versions ${revParam ? "WHERE revision = ?" : ""} ORDER BY revision DESC LIMIT ?
  `).bind(id, subject, subject, subject, subject, ...(revParam ? [Number(revParam), 1] : [MAX_REVISIONS_PER_MAP + 50]))
    .all<StoredRevisionSummary & { isMilestone: number | boolean; document: string }>();
  if (!results.length) throw new HttpError(404, "导图或历史版本不可用。");
  const missingEmailSubjects = results.filter((row) => !row.savedByEmail).map((row) => row.savedBy);
  const fallbackEmails = missingEmailSubjects.length > 0
    ? await resolveSubjectEmailMap(db, id, missingEmailSubjects)
    : new Map<string, string>();
  const normalized = results.map((row) => ({
    ...row,
    savedByEmail: row.savedByEmail ?? fallbackEmails.get(row.savedBy) ?? null,
    milestoneName: row.milestoneName ?? null,
    isMilestone: Boolean(row.isMilestone),
  }));
  if (!revParam) return json(normalized);
  const entry = normalized[0];
  const etag = `"rev-${id}-${entry.revision}"`;
  const headers = securityHeaders({ ETag: etag, "Cache-Control": "no-store" });
  if (request.headers.get("If-None-Match") === etag) {
    return new Response(null, { status: 304, headers });
  }
  return json({ ...entry, document: await unpackDocument(env, db, id, entry.document) }, 200, [], headers);
}
