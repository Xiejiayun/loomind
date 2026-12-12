import { collectAllTopics, type MindmapSheet } from "@mindmap/core/model";
import type { DbClient } from "./db-session.js";
import { unpackDocumentSheets } from "./document-storage.js";
import { HttpError } from "./http.js";
import { mapAccessSql } from "./permissions.js";

export const DOCUMENT_FEATURES_HEADER = "X-Loomind-Document-Features";
export const SOURCE_EVIDENCE_FEATURE = "source-evidence-v1";

/** Only fields that the pre-feature client is known to omit. Unrelated edits remain writable. */
export function sourceEvidenceProjection(sheets: readonly MindmapSheet[]): string | null {
  const entries: Array<{ key: string; value: unknown }> = [];
  const add = (path: string[], value: unknown) => {
    if (value !== undefined) entries.push({ key: JSON.stringify(path), value });
  };
  for (const sheet of sheets) {
    add([sheet.id, "sourceTask"], sheet.sourceTask);
    for (const topic of collectAllTopics(sheet).values()) {
      add([sheet.id, "topic", topic.id, "evidenceBinding"], topic.provenance?.evidenceBinding);
      add([sheet.id, "topic", topic.id, "evidenceRequired"], topic.provenance?.evidenceRequired);
    }
    for (const slide of sheet.pitchDeck?.slides ?? []) add([sheet.id, "slide", slide.slideId, "sourceCitations"], slide.sourceCitations);
  }
  if (!entries.length) return null;
  entries.sort((a, b) => a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
  return JSON.stringify(entries, (_key, value: unknown) => value && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
}

/**
 * Compatibility declaration, not authorization: known new clients may intentionally remove
 * fields/sheets, undo or restore older documents. Legacy writes must preserve saved metadata.
 * This does not decode Loro or claim JSON/checkpoint semantic equivalence.
 */
export async function assertCompatibleDocumentWrite(
  request: Request, env: Env, db: DbClient, subject: string, id: string, revision: number,
  incomingSheets?: readonly MindmapSheet[],
): Promise<void> {
  if (revision === 0 || request.headers.get(DOCUMENT_FEATURES_HEADER)?.split(",").map((value) => value.trim()).includes(SOURCE_EVIDENCE_FEATURE)) return;
  // Read only a writable document at the exact CAS revision. Permission changes and
  // intervening writes still fail the existing atomic update; no stale baseline is applied.
  const current = await db.prepare(`SELECT m.document FROM mindmaps m
    WHERE m.id = ? AND m.revision = ? AND ${mapAccessSql(true)}`)
    .bind(id, revision, subject, subject, subject, subject).first<{ document: string }>();
  if (!current) return;
  const saved = sourceEvidenceProjection(await unpackDocumentSheets(env, db, id, current.document));
  if (saved === null || (incomingSheets && sourceEvidenceProjection(incomingSheets) === saved)) return;
  // 409 makes old clients merge and retry. 426 leaves their local copy unsynced and
  // shows the reason, without interpreting a format downgrade as an ordinary conflict.
  const zh = (request.headers.get("X-Loomind-Locale") ?? "zh").toLowerCase().startsWith("zh");
  throw new HttpError(426, zh
    ? "当前页面版本无法完整保存这张图的资料与证据。云端未修改；请先导出本机副本，再刷新页面后继续。"
    : "This page version cannot preserve this map's source and evidence data. Cloud content is unchanged. Export your local copy, then refresh the page before continuing.");
}
