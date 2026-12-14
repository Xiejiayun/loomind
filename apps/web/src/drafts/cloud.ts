import { getLocale } from "@mindmap/core/i18n";
import { safeParseMindmapDocument, type MindmapDocument } from "@mindmap/core/model";
import { captureDbBookmark, dbBookmarkHeaders } from "../db-bookmark.js";
import { getWebMessages } from "../i18n.js";
import { DRAFT_LIMIT, LIVE_HEADER, LIVE_KNOWN_HEADER, MAP_ID, NEXT_MAPS_HEADER, OWNER_HEADER, TRASH_PAGE_SIZE, type CloudDraft, type LiveCheckpoint, type MindmapSummary, type TrashedMapSummary, type TrashSelection } from "./shared.js";

const DOCUMENT_TIMEOUT_MS = 60_000;
export const GZIP_UPLOAD_THRESHOLD_BYTES = 4 * 1024;
// Compatibility declaration, not authorization. Editor access and revision are still checked.
const DOCUMENT_FEATURE_HEADERS = { "X-Loomind-Document-Features": "source-evidence-v1" };
const utf8Encoder = new TextEncoder();

async function compressJsonPayload(payload: string): Promise<{ body: Uint8Array<ArrayBuffer>; compressed: true } | { body: string; compressed: false }> {
  if (typeof CompressionStream === "undefined") {
    return { body: payload, compressed: false };
  }
  const rawBytes = utf8Encoder.encode(payload);
  if (rawBytes.byteLength <= GZIP_UPLOAD_THRESHOLD_BYTES) {
    return { body: payload, compressed: false };
  }
  try {
    const stream = new CompressionStream("gzip");
    const writer = stream.writable.getWriter();
    const writePromise = writer.write(rawBytes as BufferSource).then(() => writer.close());
    const readPromise = new Response(stream.readable).arrayBuffer();
    const [, compressedBuf] = await Promise.all([writePromise, readPromise]);
    const compressed = new Uint8Array(compressedBuf);
    if (compressed.byteLength < rawBytes.byteLength) {
      return { body: compressed, compressed: true };
    }
  } catch {
    // Fall back transparently to plain UTF-8 JSON if CompressionStream fails in the host runtime.
  }
  return { body: payload, compressed: false };
}

function shouldTryGzipPayload(payload: string): boolean {
  return typeof CompressionStream !== "undefined" && payload.length > GZIP_UPLOAD_THRESHOLD_BYTES;
}

export class CloudError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

async function requestMaps(owner: string, path: string, init?: RequestInit, timeout = 12_000) {
  const err = getWebMessages().errors;
  const response = await fetch(`/api/mindmaps${path}`, {
    ...init, headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders(), ...init?.headers }, credentials: "same-origin", cache: "no-store",
    signal: AbortSignal.timeout(timeout),
  }).catch(() => { throw new CloudError(0, err.cloudConnect); });
  captureDbBookmark(response);
  const data: unknown = await response.json().catch(() => { throw new CloudError(503, err.cloudUnavailable); });
  const record = asRecord(data);
  if (!response.ok) throw new CloudError(response.status, typeof record?.error === "string" ? record.error : err.cloudSyncFailed);
  return { data, response };
}

async function request(owner: string, id: string, init?: RequestInit): Promise<unknown> {
  if (!MAP_ID.test(id)) throw new CloudError(400, getWebMessages().errors.invalidMapId);
  const { data } = await requestMaps(owner, `/${id}`, init, !init?.method || init.method === "PUT" ? DOCUMENT_TIMEOUT_MS : 12_000);
  return data;
}

async function listPage(owner: string, path: "" | "/trash", cursor?: string) {
  const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
  const { data, response } = await requestMaps(owner, path + query);
  const nextCursor = response.headers.get(NEXT_MAPS_HEADER) ?? undefined;
  if (!Array.isArray(data) || (nextCursor !== undefined && (!nextCursor || nextCursor === cursor || !data.length)) ||
      !data.every((item) => item && typeof item.id === "string" && MAP_ID.test(item.id) && typeof item.title === "string" && typeof item.updatedAt === "string" &&
      (item.workspaceId === null || (typeof item.workspaceId === "string" && MAP_ID.test(item.workspaceId))) &&
      ((path === "" && item.revision === undefined) || (Number.isSafeInteger(item.revision) && item.revision >= 1)) &&
      (path === "" ? ["owner", "editor", "viewer"].includes(item.access) : typeof item.deletedAt === "string" && Number.isFinite(Date.parse(item.deletedAt))))) {
    throw new CloudError(502, getWebMessages().errors.cloudListInvalid);
  }
  return { items: data, nextCursor };
}

export function listCloudPage(owner: string, cursor?: string): Promise<{ items: MindmapSummary[]; nextCursor?: string }> {
  return listPage(owner, "", cursor);
}

export function listTrashPage(owner: string, cursor?: string): Promise<{ items: TrashedMapSummary[]; nextCursor?: string }> {
  return listPage(owner, "/trash", cursor);
}

export async function readCloud(
  owner: string,
  id: string,
  live = false,
  knownLive?: { revision: number; room: string },
): Promise<CloudDraft> {
  if (live && knownLive && knownLive.revision > 0 && MAP_ID.test(knownLive.room)) {
    const err = getWebMessages().errors;
    if (!MAP_ID.test(id)) throw new CloudError(400, err.invalidMapId);
    const response = await fetch(`/api/mindmaps/${id}`, {
      headers: {
        [OWNER_HEADER]: owner,
        "X-Loomind-Locale": getLocale(),
        ...dbBookmarkHeaders(),
        [LIVE_HEADER]: "1",
        [LIVE_KNOWN_HEADER]: `${knownLive.revision}:${knownLive.room}`,
      },
      credentials: "same-origin",
      cache: "no-store",
      signal: AbortSignal.timeout(DOCUMENT_TIMEOUT_MS),
    }).catch(() => { throw new CloudError(0, err.cloudConnect); });
    captureDbBookmark(response);
    if (response.status === 304) {
      return { revision: knownLive.revision, document: null, notModified: true };
    }
    const data: unknown = await response.json().catch(() => { throw new CloudError(503, err.cloudUnavailable); });
    const record = asRecord(data);
    if (!response.ok) throw new CloudError(response.status, typeof record?.error === "string" ? record.error : err.cloudSyncFailed);
    return parseCloudDraft(data);
  }
  return parseCloudDraft(await request(owner, id, live ? { headers: { [LIVE_HEADER]: "1" } } : undefined));
}

function parseCloudDraft(data: unknown): CloudDraft {
  const record = asRecord(data);
  if (record?.revision === 0 && record.document === null) return data as CloudDraft;
  if (!record || typeof record.revision !== "number" || !Number.isSafeInteger(record.revision) || record.revision < 1) {
    throw new CloudError(502, getWebMessages().errors.cloudDraftInvalid);
  }
  const parsed = safeParseMindmapDocument(record.document);
  if (!parsed.success) {
    throw new CloudError(502, getWebMessages().errors.cloudDraftInvalid);
  }
  if (parsed.data !== record.document) {
    return { ...(data as CloudDraft), document: parsed.data };
  }
  return data as CloudDraft;
}

export async function seedCloud(owner: string, id: string, revision: number, checkpoint: LiveCheckpoint) {
  const rawPayload = JSON.stringify({ checkpoint });
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "If-Match": `"${revision}"`,
    [LIVE_HEADER]: "seed",
    ...DOCUMENT_FEATURE_HEADERS,
  };
  let body: BodyInit = rawPayload;
  if (shouldTryGzipPayload(rawPayload)) {
    const encoded = await compressJsonPayload(rawPayload);
    body = encoded.body;
    if (encoded.compressed) headers["Content-Encoding"] = "gzip";
  }
  const data = await request(owner, id, { method: "PUT", headers, body });
  const record = asRecord(data);
  if (record?.revision !== revision || record.room !== checkpoint.room) throw new CloudError(502, getWebMessages().errors.cloudNoAck);
}

export type ViewAccess = { owner: string } | { token: string; password?: string };

export interface PublicViewMeta {
  citations: "legacy" | "none" | "metadata" | "excerpts";
  hideNotes: boolean;
  allowCopy: boolean;
  pinnedRevision: number | null;
}

function parsePublicViewMeta(raw: unknown): PublicViewMeta | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const citations = rec.citations === "none" || rec.citations === "metadata" || rec.citations === "excerpts" || rec.citations === "legacy"
    ? rec.citations
    : "legacy";
  const pinnedRevision = typeof rec.pinnedRevision === "number" && Number.isInteger(rec.pinnedRevision) && rec.pinnedRevision > 0
    ? rec.pinnedRevision
    : null;
  return {
    citations,
    hideNotes: Boolean(rec.hideNotes),
    allowCopy: Boolean(rec.allowCopy),
    pinnedRevision,
  };
}

export async function readViewSnapshot(
  id: string,
  access: ViewAccess,
  revision: number,
  signal: AbortSignal,
  etag?: string,
) {
  const member = "owner" in access;
  if (!MAP_ID.test(id) || (!member && !access.token)) throw new CloudError(404, getWebMessages().editorWorkspace.mapUnavailable);
  const headers = new Headers({
    "X-Loomind-Locale": getLocale(),
    ...(member ? { [OWNER_HEADER]: access.owner, ...dbBookmarkHeaders() } : { Authorization: `Bearer ${access.token}` }),
    ...(!member && access.password ? { "X-Loomind-Share-Password": access.password } : {}),
  });
  if (revision) headers.set("If-None-Match", etag ?? `"${revision}"`);
  const response = await fetch(`/api/${member ? "mindmaps" : "public-maps"}/${id}`, {
    headers, credentials: member ? "same-origin" : "omit", cache: "no-store", referrerPolicy: "no-referrer",
    signal: AbortSignal.any([signal, AbortSignal.timeout(DOCUMENT_TIMEOUT_MS)]),
  });
  if (member) captureDbBookmark(response);
  if (response.status === 304 && (etag || revision)) return null;
  if (!response.ok) throw new CloudError(response.status, getWebMessages().editorWorkspace.readSharedError);
  const rawBody: unknown = await response.json();
  const snapshot = parseCloudDraft(rawBody);
  if (!snapshot.document) throw new CloudError(404, getWebMessages().editorWorkspace.mapUnavailable);
  const bodyRec = asRecord(rawBody);
  const publicMeta = !member ? parsePublicViewMeta(bodyRec?.publicMeta) : undefined;
  return {
    revision: snapshot.revision,
    document: snapshot.document,
    etag: response.headers.get("ETag") ?? undefined,
    publicMeta,
  };
}

export async function writeCloud(owner: string, id: string, revision: number, document: MindmapDocument, workspaceId?: string | null, checkpoint?: LiveCheckpoint): Promise<number> {
  const body = JSON.stringify(document);
  if (body.length * 3 > DRAFT_LIMIT && new Blob([body]).size > DRAFT_LIMIT) {
    throw new CloudError(413, getWebMessages().errors.draftSizeLimit);
  }
  const headers: Record<string, string> = { "Content-Type": "application/json", "If-Match": `"${revision}"`, ...DOCUMENT_FEATURE_HEADERS };
  if (checkpoint) headers[LIVE_HEADER] = "1";
  if (revision === 0 && workspaceId) headers["X-Loomind-Workspace"] = workspaceId;
  const payload = checkpoint
    ? body.length > 2 && body.endsWith("}")
      ? `${body.slice(0, -1)},"checkpoint":${JSON.stringify(checkpoint)}}`
      : JSON.stringify({ ...document, checkpoint })
    : body;
  let wireBody: BodyInit = payload;
  if (shouldTryGzipPayload(payload)) {
    const encoded = await compressJsonPayload(payload);
    wireBody = encoded.body;
    if (encoded.compressed) {
      headers["Content-Encoding"] = "gzip";
    }
  }
  const data = await request(owner, id, { method: "PUT", headers, body: wireBody });
  const record = asRecord(data);
  if (!record || record.revision !== revision + 1 || (checkpoint && record.room !== checkpoint.room)) throw new CloudError(502, getWebMessages().errors.cloudNoAck);
  return record.revision;
}

export async function deleteCloud(owner: string, id: string, permanent = false): Promise<void> {
  if (!MAP_ID.test(id)) throw new CloudError(400, getWebMessages().errors.invalidMapId);
  const err = getWebMessages().errors;
  const response = await fetch(`/api/mindmaps/${id}${permanent ? "" : "?trash=true"}`, {
    method: "DELETE",
    headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  }).catch(() => { throw new CloudError(0, err.cloudConnect); });
  captureDbBookmark(response);
  const data: unknown = await response.json().catch(() => { throw new CloudError(503, err.cloudUnavailable); });
  const rec = asRecord(data);
  if (!response.ok) throw new CloudError(response.status, typeof rec?.error === "string" ? rec.error : err.cloudSyncFailed);
}

export async function purgeTrash(owner: string, selections: TrashSelection[]): Promise<string[]> {
  const items = selections.map(({ id, revision, deletedAt }) => ({ id, revision, deletedAt }));
  const requested = new Set(items.map((item) => item.id));
  if (!items.length || items.length > TRASH_PAGE_SIZE || items.length !== requested.size) {
    throw new CloudError(400, getWebMessages().errors.cloudListInvalid);
  }
  const { data } = await requestMaps(owner, "/trash", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ items }),
  }, 15_000);
  const result = asRecord(data);
  const ids = result?.ids;
  if (!Array.isArray(ids) || result?.deleted !== ids.length || !ids.every((id) => requested.delete(id))) {
    throw new CloudError(502, getWebMessages().errors.cloudListInvalid);
  }
  return ids;
}

export async function restoreCloud(
  owner: string,
  id: string,
  asCopy = false,
): Promise<{ restored: boolean; id: string; title?: string; workspaceId?: string | null; asCopy: boolean }> {
  if (!MAP_ID.test(id)) throw new CloudError(400, getWebMessages().errors.invalidMapId);
  const err = getWebMessages().errors;
  const response = await fetch(`/api/mindmaps/${id}/restore`, {
    method: "POST",
    headers: { [OWNER_HEADER]: owner, "Content-Type": "application/json", "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify({ asCopy }),
    signal: AbortSignal.timeout(DOCUMENT_TIMEOUT_MS),
  }).catch(() => { throw new CloudError(0, err.cloudConnect); });
  captureDbBookmark(response);
  const data: unknown = await response.json().catch(() => { throw new CloudError(503, err.cloudUnavailable); });
  const rec = asRecord(data);
  if (!response.ok) throw new CloudError(response.status, typeof rec?.error === "string" ? rec.error : err.cloudSyncFailed);
  return data as { restored: boolean; id: string; title?: string; workspaceId?: string | null; asCopy: boolean };
}

export async function setRevisionMilestone(
  owner: string,
  id: string,
  revision: number,
  name: string,
): Promise<{ revision: number; milestoneName: string | null; isMilestone: boolean }> {
  if (!MAP_ID.test(id)) throw new CloudError(400, getWebMessages().errors.invalidMapId);
  const err = getWebMessages().errors;
  const response = await fetch(`/api/mindmaps/${id}/revisions/${revision}/milestone`, {
    method: "POST",
    headers: { [OWNER_HEADER]: owner, "Content-Type": "application/json", "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
    credentials: "same-origin",
    cache: "no-store",
    body: JSON.stringify({ name }),
    signal: AbortSignal.timeout(12_000),
  }).catch(() => { throw new CloudError(0, err.cloudConnect); });
  captureDbBookmark(response);
  const data: unknown = await response.json().catch(() => { throw new CloudError(503, err.cloudUnavailable); });
  const rec = asRecord(data);
  if (!response.ok) throw new CloudError(response.status, typeof rec?.error === "string" ? rec.error : err.cloudSyncFailed);
  return data as { revision: number; milestoneName: string | null; isMilestone: boolean };
}

export interface MindmapRevisionSummary {
  revision: number;
  title: string;
  savedBy: string;
  savedByEmail?: string | null;
  createdAt: string;
  milestoneName?: string | null;
  isMilestone?: boolean;
}

export interface MindmapRevisionSnapshot extends MindmapRevisionSummary {
  document: MindmapDocument;
}

export async function listRevisions(owner: string, id: string): Promise<MindmapRevisionSummary[]> {
  if (!MAP_ID.test(id)) throw new CloudError(400, getWebMessages().errors.invalidMapId);
  const err = getWebMessages().errors;
  const response = await fetch(`/api/mindmaps/${id}/revisions`, {
    headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(12_000),
  }).catch(() => { throw new CloudError(0, err.cloudConnect); });
  captureDbBookmark(response);
  const data: unknown = await response.json().catch(() => { throw new CloudError(503, err.cloudUnavailable); });
  if (!response.ok) {
    const rec = asRecord(data);
    throw new CloudError(response.status, typeof rec?.error === "string" ? rec.error : err.cloudSyncFailed);
  }
  if (!Array.isArray(data) || !data.every((item) => item && typeof item.revision === "number" && typeof item.title === "string" && typeof item.createdAt === "string")) {
    throw new CloudError(502, err.cloudListInvalid);
  }
  return data as MindmapRevisionSummary[];
}

export async function readRevision(owner: string, id: string, revision: number): Promise<MindmapRevisionSnapshot> {
  if (!MAP_ID.test(id)) throw new CloudError(400, getWebMessages().errors.invalidMapId);
  const err = getWebMessages().errors;
  const response = await fetch(`/api/mindmaps/${id}/revisions/${revision}`, {
    headers: { [OWNER_HEADER]: owner, "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
    credentials: "same-origin",
    cache: "no-store",
    signal: AbortSignal.timeout(DOCUMENT_TIMEOUT_MS),
  }).catch(() => { throw new CloudError(0, err.cloudConnect); });
  captureDbBookmark(response);
  const data: unknown = await response.json().catch(() => { throw new CloudError(503, err.cloudUnavailable); });
  const rec = asRecord(data);
  if (!response.ok) {
    throw new CloudError(response.status, typeof rec?.error === "string" ? rec.error : err.cloudSyncFailed);
  }
  const parsed = safeParseMindmapDocument(rec?.document);
  if (!rec || typeof rec.revision !== "number" || typeof rec.title !== "string" || typeof rec.createdAt !== "string" || !parsed.success) {
    throw new CloudError(502, err.cloudDraftInvalid);
  }
  return parsed.data !== rec.document ? { ...(data as MindmapRevisionSnapshot), document: parsed.data } : (data as MindmapRevisionSnapshot);
}
