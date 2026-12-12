import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { getLocale, type Locale } from "../i18n.js";
import type { MindmapDocument } from "../model/document.js";
import { compileMindmapToBrief, getBriefEvidenceReport, type BriefDeliverableKind, type BriefEvidenceReport } from "./brief-compiler.js";

export interface DeliverableSnapshotOptions {
  sheetId?: string;
  mapId?: string;
  /** Supply only a revision known to contain this captured document. */
  cloudRevision?: number;
  generatedAt?: string;
}

export interface DeliverableSnapshot {
  readonly version: 1;
  /** Deep-frozen copy shared by Memo and Pitch. Never write a generated deck here. */
  readonly document: MindmapDocument;
  readonly sheetId: string;
  readonly fingerprint: string;
  readonly generatedAt: string;
  readonly mapId?: string;
  readonly cloudRevision?: number;
  readonly evidence: BriefEvidenceReport;
}

function stableJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) return item;
    return Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
}

/** Includes the selected sheet, document theme and assets used by delivery. */
export function getDeliverableFingerprint(doc: MindmapDocument, sheetId: string = doc.activeSheetId): string | null {
  const sheet = doc.sheets.find((s) => s.id === sheetId);
  if (!sheet) return null;
  const input = stableJson({ version: 1, sheet, theme: doc.theme, assets: doc.assets });
  return bytesToHex(sha256(new TextEncoder().encode(input)));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/**
 * Capture once at delivery entry, then give this document to both compilers.
 * Hashing and copying are synchronous, so no later live edit can enter the copy.
 * This is a local content checkpoint, not a cloud save or a publication grant.
 */
export function createDeliverableSnapshot(doc: MindmapDocument, options: DeliverableSnapshotOptions = {}): DeliverableSnapshot {
  const sheetId = options.sheetId ?? doc.activeSheetId;
  if (!doc.sheets.some((sheet) => sheet.id === sheetId)) throw new Error("Cannot snapshot a missing sheet.");
  if (options.cloudRevision !== undefined && (!Number.isSafeInteger(options.cloudRevision) || options.cloudRevision < 1)) {
    throw new Error("Cloud revision must be a positive safe integer.");
  }
  const time = new Date(options.generatedAt ?? Date.now());
  if (!Number.isFinite(time.getTime())) throw new Error("Invalid snapshot generation time.");
  const document = structuredClone(doc);
  const sheet = document.sheets.find((candidate) => candidate.id === sheetId)!;
  return deepFreeze({
    version: 1,
    document,
    sheetId,
    fingerprint: getDeliverableFingerprint(document, sheetId)!,
    generatedAt: time.toISOString(),
    ...(options.mapId !== undefined ? { mapId: options.mapId } : {}),
    ...(options.cloudRevision !== undefined ? { cloudRevision: options.cloudRevision } : {}),
    evidence: getBriefEvidenceReport(sheet),
  });
}

export function isDeliverableSnapshotCurrent(snapshot: DeliverableSnapshot, liveDocument: MindmapDocument): boolean {
  return getDeliverableFingerprint(liveDocument, snapshot.sheetId) === snapshot.fingerprint;
}

export function compileDeliverableSnapshotToBrief(
  snapshot: DeliverableSnapshot,
  kind: BriefDeliverableKind = "decision-memo",
  locale: Locale = getLocale(),
): string {
  return compileMindmapToBrief(snapshot.document, kind, locale, snapshot.sheetId, snapshot);
}
