import { MAP_ID } from "../src/drafts/shared.js";
import { recordActivity } from "./activity.js";
import { pruneOrphanContentBlobs } from "./content-storage.js";
import type { DbClient } from "./db-session.js";
import { unpackDocument } from "./document-storage.js";
import { HttpError, json, readJson, requireOrigin } from "./http.js";
import { syncKnowledgeIndex } from "./knowledge.js";
import { workspaceRole } from "./permissions.js";

const capacity = 50;
const access = (write: boolean) => `EXISTS (SELECT 1 FROM workspaces w WHERE w.id = ?1 AND (w.owner = ?2 OR EXISTS (
  SELECT 1 FROM workspace_members wm WHERE wm.workspace_id = w.id AND wm.subject = ?2 ${write ? "AND wm.role = 'editor'" : ""}
)))`;

function isMissingColumnError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /no such column|has no column named/i.test(msg);
}

export async function workspaceTemplates(
  request: Request,
  env: Env,
  db: DbClient,
  subject: string,
  workspace: string,
  template?: string,
  copies?: string,
  actorEmail?: string,
) {
  if (!MAP_ID.test(workspace) || (template && !MAP_ID.test(template))) throw new HttpError(404, "模板不存在。");
  const methods = !template ? ["GET", "POST"] : copies ? ["POST"] : ["DELETE"];
  if (!methods.includes(request.method)) return json({ error: "请求方法不支持。" }, 405, [], { Allow: methods.join(", ") });
  const role = await workspaceRole(db, subject, workspace);
  if (!role) throw new HttpError(404, "工作空间不存在或无权访问。");
  if (request.method === "GET") {
    const list = await db.prepare(`SELECT id, substr(title, 1, 120) AS title, created_at AS createdAt FROM workspace_templates
      WHERE workspace_id = ?1 AND ${access(false)} ORDER BY created_at DESC, id`).bind(workspace, subject).all();
    return json(list.results);
  }
  requireOrigin(request, env);
  if (role === "viewer") throw new HttpError(403, "只有该工作空间的编辑者可以管理模板或创建副本。");
  if (request.method === "DELETE") {
    const [result] = await db.batch([
      db.prepare(`DELETE FROM workspace_templates WHERE workspace_id = ?1 AND id = ?3 AND ${access(true)} RETURNING title`)
        .bind(workspace, subject, template!),
      db.prepare(`DELETE FROM content_blob_refs WHERE resource_id = ?3 AND ref_kind = 'template' AND ${access(true)}`)
        .bind(workspace, subject, template!),
    ]);
    if (!result.meta.changes) throw new HttpError(404, "模板不存在。");
    const removedTitle = (result.results[0] as { title?: string } | undefined)?.title ?? template!;
    await Promise.all([
      pruneOrphanContentBlobs(env, db, { minAgeMs: 0, limit: 16, includeR2: false }).catch(() => {}),
      recordActivity(db, {
        workspaceId: workspace,
        actorSub: subject,
        actorEmail: actorEmail ?? null,
        action: "template_deleted",
        targetName: removedTitle,
        detail: { templateId: template },
      }),
    ]);
    return json({ deleted: true });
  }

  const id = crypto.randomUUID();
  if (!template) {
    const input = await readJson(request, 1024, "请求过大。");
    const source = input && typeof input === "object" && "mindmapId" in input ? input.mindmapId : null;
    if (typeof source !== "string" || !MAP_ID.test(source)) throw new HttpError(400, "无效的来源导图。");
    // Only allow active (non-trashed) mindmaps to be published as team templates; zero-copy blob refs when content-addressed.
    const [saved] = await db.batch<{ title: string }>([
      db.prepare(`INSERT INTO workspace_templates (id, workspace_id, title, document)
        SELECT ?4, m.workspace_id, m.title, m.document FROM mindmaps m
        WHERE m.workspace_id = ?1 AND m.id = ?3 AND m.deleted_at IS NULL AND ${access(true)}
        AND (SELECT count(*) FROM workspace_templates WHERE workspace_id = ?1) < ?5
        RETURNING title`).bind(workspace, subject, source, id, capacity),
      db.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
        SELECT t.id, 'template', 'head', substr(t.document, 6)
        FROM workspace_templates t
        WHERE t.id = ? AND substr(t.document, 1, 5) = 'blob:'
        ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256`).bind(id),
      db.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
        SELECT t.id, 'template', ref.ref_key, ref.sha256
        FROM workspace_templates t
        JOIN content_blob_refs ref ON ref.resource_id = ? AND ref.ref_kind = 'mindmap' AND ref.ref_key LIKE 'asset:%'
        WHERE t.id = ?
        ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256`).bind(source, id),
      db.prepare(`INSERT INTO workspace_template_blocks (template_id, digest, content)
        SELECT DISTINCT t.id, part.value, block.content FROM workspace_templates t,
          json_each(CASE WHEN substr(t.document, 1, 1) = '[' THEN t.document ELSE '[]' END) AS part
        LEFT JOIN mindmap_document_blocks block ON block.mindmap_id = ? AND block.digest = part.value
        WHERE t.id = ?`).bind(source, id),
    ]);
    if (!saved.meta.changes) {
      const count = await db.prepare(`SELECT count(*) AS count FROM workspace_templates WHERE workspace_id = ?1 AND ${access(true)}`).bind(workspace, subject).first<number>("count");
      if (count === capacity) throw new HttpError(409, "工作空间已保存 50 个模板，请先删除旧模板。");
      throw new HttpError(404, "未找到该工作空间内已保存的导图。");
    }
    await recordActivity(db, {
      workspaceId: workspace,
      mindmapId: source,
      actorSub: subject,
      actorEmail: actorEmail ?? null,
      action: "template_published",
      targetName: saved.results[0]?.title ?? id,
      detail: { templateId: id, sourceMapId: source },
    });
    return json({ id }, 201);
  }

  const token = crypto.randomUUID();
  const normalizedEmail = actorEmail?.trim().toLowerCase() ?? null;
  const runCopy = (withEmailCol: boolean) => db.batch<{ title: string; document: string }>([
    db.prepare(`INSERT INTO mindmaps (id, owner, title, revision, document, workspace_id, save_token)
      SELECT ?4, ?2, title, 1, document, workspace_id, ?5 FROM workspace_templates WHERE workspace_id = ?1 AND id = ?3 AND ${access(true)}
      RETURNING substr(title, 1, 120) AS title, document`).bind(workspace, subject, template, id, token),
    db.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
      SELECT m.id, 'mindmap', 'head', substr(m.document, 6)
      FROM mindmaps m WHERE m.id = ? AND m.save_token = ? AND substr(m.document, 1, 5) = 'blob:'
      ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256`).bind(id, token),
    db.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
      SELECT m.id, 'revision', '1', substr(m.document, 6)
      FROM mindmaps m WHERE m.id = ? AND m.save_token = ? AND substr(m.document, 1, 5) = 'blob:'
      ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256`).bind(id, token),
    db.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
      SELECT m.id, 'mindmap', ref.ref_key, ref.sha256
      FROM mindmaps m
      JOIN content_blob_refs ref ON ref.resource_id = ? AND ref.ref_kind = 'template' AND ref.ref_key LIKE 'asset:%'
      WHERE m.id = ? AND m.save_token = ?
      ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256`).bind(template, id, token),
    db.prepare(`INSERT INTO content_blob_refs (resource_id, ref_kind, ref_key, sha256)
      SELECT m.id, 'revision', '1:' || ref.ref_key, ref.sha256
      FROM mindmaps m
      JOIN content_blob_refs ref ON ref.resource_id = ? AND ref.ref_kind = 'template' AND ref.ref_key LIKE 'asset:%'
      WHERE m.id = ? AND m.save_token = ?
      ON CONFLICT(resource_id, ref_kind, ref_key) DO UPDATE SET sha256 = excluded.sha256`).bind(template, id, token),
    db.prepare(`INSERT INTO mindmap_document_blocks (mindmap_id, digest, content)
      SELECT DISTINCT m.id, part.value, block.content FROM mindmaps m,
        json_each(CASE WHEN substr(m.document, 1, 1) = '[' THEN m.document ELSE '[]' END) AS part
      LEFT JOIN workspace_template_blocks block ON block.template_id = ? AND block.digest = part.value
      WHERE m.id = ? AND m.save_token = ?`).bind(template, id, token),
    withEmailCol
      ? db.prepare(`INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by, saved_by_email)
          SELECT id, revision, title, document, owner, ? FROM mindmaps WHERE id = ? AND save_token = ?`).bind(normalizedEmail, id, token)
      : db.prepare(`INSERT INTO mindmap_revisions (mindmap_id, revision, title, document, saved_by)
          SELECT id, revision, title, document, owner FROM mindmaps WHERE id = ? AND save_token = ?`).bind(id, token),
  ]);

  let copyResults: D1Result<{ title: string; document: string }>[];
  try {
    copyResults = await runCopy(true);
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    copyResults = await runCopy(false);
  }
  const [created] = copyResults;
  if (!created.results.length) throw new HttpError(404, "模板不存在或无权创建副本。");
  // Index copied mindmap immediately so cross-map search finds template-based maps before first edit.
  try {
    const doc = await unpackDocument(env, db, id, created.results[0].document);
    await syncKnowledgeIndex(db, id, doc, { revision: 1, saveToken: token });
  } catch {
    console.warn(JSON.stringify({ event: "knowledge_index_pending" }));
  }
  await recordActivity(db, {
    workspaceId: workspace,
    mindmapId: id,
    actorSub: subject,
    actorEmail: normalizedEmail,
    action: "map_created_from_template",
    targetName: created.results[0].title,
    detail: { templateId: template },
  });
  return json({ id, title: created.results[0].title, workspaceId: workspace }, 201);
}
