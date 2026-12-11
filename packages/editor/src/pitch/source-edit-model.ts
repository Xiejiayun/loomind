import { canonicalJson, PitchSlideV2Schema, type MindmapDocument, type PitchSlideV2, type SlideBlock } from "@loomind/core";
import {
  DEFAULT_MANUAL_EDIT_MESSAGES, prepareManualPitchPatch, readPitchSourceValue,
  type ManualEditMessages, type PitchManualChange, type PitchSourcePath,
} from "./manual-grounding.js";
import { isPitchSlideTargetCurrent, type PitchSlideTarget } from "./source-target.js";

export type { ManualEditMessages, PitchSourcePath } from "./manual-grounding.js";
export type PitchNoteList = "talkingPoints" | "caveatsAndSources";
export interface SourceDraftValue { present: boolean; text: string }
export interface SourceField extends PitchManualChange {
  key: string;
  labelKey: string;
  value: SourceDraftValue;
  input: "text" | "finite-number" | "duration";
  optional: boolean;
  removable: boolean;
  minLength?: number;
  maxLength?: number;
  section: "slide" | "block" | "notes";
  blockIndex?: number;
  blockKind?: SlideBlock["kind"];
  itemIndex?: number;
  rowIndex?: number;
  columnIndex?: number;
  seriesIndex?: number;
  valueIndex?: number;
  noteList?: PitchNoteList;
  groundedPath?: PitchSourcePath;
}
export interface DraftNoteRow { key: string; sourceIndex?: number; text: string }
export interface PitchSourceDraft {
  target: PitchSlideTarget;
  rawSnapshot: PitchSlideV2;
  fields: readonly SourceField[];
  values: ReadonlyMap<string, SourceDraftValue>;
  notesLists: Record<PitchNoteList, readonly DraftNoteRow[]>;
}
export interface SourceFieldError {
  key?: string;
  path: PitchSourcePath;
  code: "schema" | "number" | "duration" | "required" | "too-long" | "too-many" | "warning-capacity";
  limit?: number;
  message: string;
}
export type PitchSourceEditResult =
  | { kind: "unchanged" }
  | { kind: "stale" }
  | { kind: "invalid"; errors: readonly SourceFieldError[] }
  | { kind: "ready"; patch: Partial<PitchSlideV2>; verificationNotice?: string };

const pathKey = (path: PitchSourcePath): string => path.join(".");
const numberText = (value: number): string => Object.is(value, -0) ? "-0" : String(value);
function displayValue(value: unknown): SourceDraftValue {
  return { present: value !== undefined, text: value === undefined ? "" : typeof value === "string" ? value :
    typeof value === "number" ? numberText(value) : JSON.stringify(value, null, 2) };
}

type FieldOptions = Partial<Pick<SourceField, "input" | "optional" | "removable" | "minLength" | "maxLength" |
  "claimRole" | "sourcePaths" | "literal" | "itemIndex" | "rowIndex" | "columnIndex" | "seriesIndex" | "valueIndex" | "noteList" | "groundedPath">>;

/** Raw source only. Layout projections and caps never participate in enumeration. */
export function describePitchSourceFields(slide: PitchSlideV2): readonly SourceField[] {
  const fields: SourceField[] = [];
  const add = (path: PitchSourcePath, labelKey: string, maxLength: number | undefined, options: FieldOptions = {}) => {
    const blockIndex = path[0] === "blocks" ? path[1] as number : undefined;
    const optional = options.optional ?? false;
    fields.push({
      key: pathKey(path), path, labelKey, value: displayValue(readPitchSourceValue(slide, path)),
      input: "text", optional, removable: optional, minLength: 0, maxLength, claimRole: "source-context",
      section: blockIndex !== undefined ? "block" : path[0] === "speakerNotes" ? "notes" : "slide",
      ...(blockIndex !== undefined ? { blockIndex, blockKind: slide.blocks[blockIndex].kind } : {}), ...options,
    });
  };
  const grounded = (path: PitchSourcePath, label: string, optional = false, options: FieldOptions = {}) => {
    const exists = readPitchSourceValue(slide, path) !== undefined;
    add([...path, "text"], label, 600, { optional, removable: optional && !exists, claimRole: "grounded", groundedPath: path, ...options });
  };
  add(["eyebrow"], "eyebrow", 80, { optional: true });
  add(["headline"], "headline", 200, { minLength: 1 });
  add(["subheadline"], "subheadline", 280, { optional: true });
  grounded(["footerTakeaway"], "takeaway", true);

  slide.blocks.forEach((block, blockIndex) => {
    const base: PitchSourcePath = ["blocks", blockIndex];
    switch (block.kind) {
      case "cards":
        block.items.forEach((item, itemIndex) => {
          const itemPath = [...base, "items", itemIndex];
          const context = { itemIndex, sourcePaths: [[...itemPath, "body"]] };
          add([...itemPath, "title"], "title", 160, { ...context, minLength: 1 });
          grounded([...itemPath, "body"], "body", false, { itemIndex });
          add([...itemPath, "badge"], "badge", 48, { ...context, optional: true });
          if (item.metric) {
            for (const [field, label, max] of [["value", "metricValue", 48], ["unit", "unit", 32], ["delta", "delta", 48], ["sample", "sample", 120]] as const) {
              add([...itemPath, "metric", field], label, max, { itemIndex, claimRole: "metric", optional: field !== "value", minLength: field === "value" ? 1 : 0 });
            }
          }
          add([...itemPath, "imageAlt"], "imageAlt", 160, { itemIndex, claimRole: "accessibility", optional: true });
        });
        break;
      case "bullets":
        block.items.forEach((_, itemIndex) => {
          const item = [...base, "items", itemIndex];
          const context = { itemIndex, sourcePaths: [[...item, "detail"]] };
          add([...item, "lead"], "lead", 180, { ...context, minLength: 1 });
          grounded([...item, "detail"], "detail", true, { itemIndex });
          add([...item, "badge"], "badge", 48, { ...context, optional: true });
        });
        break;
      case "table":
        block.columns.forEach((_, columnIndex) => add([...base, "columns", columnIndex], "column", 80, {
          columnIndex, minLength: 1, sourcePaths: block.rows.flatMap((row, rowIndex) => row.cells[columnIndex]
            ? [[...base, "rows", rowIndex, "cells", columnIndex]] : []),
        }));
        block.rows.forEach((row, rowIndex) => row.cells.forEach((_, columnIndex) => {
          grounded([...base, "rows", rowIndex, "cells", columnIndex], "cell", false, { rowIndex, columnIndex });
        }));
        break;
      case "timeline":
        block.items.forEach((_, itemIndex) => {
          const item = [...base, "items", itemIndex];
          const context = { itemIndex, sourcePaths: [[...item, "detail"]] };
          for (const [field, max, required] of [["step", 32, true], ["timeframe", 48, false], ["title", 140, true], ["owner", 80, false]] as const) {
            add([...item, field], field, max, { ...context, optional: !required, minLength: required ? 1 : 0 });
          }
          grounded([...item, "detail"], "detail", false, { itemIndex });
        });
        break;
      case "callout":
        add([...base, "label"], "label", 80, { minLength: 1, sourcePaths: [[...base, "content"]] });
        grounded([...base, "content"], "content");
        break;
      case "quote":
        add([...base, "verbatim"], "quote", 600, { minLength: 1, claimRole: "literal" });
        add([...base, "attribution"], "attribution", 160, { minLength: 1, claimRole: "literal" });
        add([...base, "locator"], "locator", 120, { optional: true, claimRole: "literal" });
        grounded([...base, "implication"], "implication", true);
        break;
      case "quadrant": {
        const contexts = block.items.map((_, index) => [...base, "items", index, "rationale"]);
        for (const [axis, labels] of [["xAxis", ["xAxisLow", "xAxisHigh"]], ["yAxis", ["yAxisLow", "yAxisHigh"]]] as const) {
          labels.forEach((label, index) => add([...base, axis, index], label, 64, { minLength: 1, sourcePaths: contexts }));
        }
        block.quadrantLabels?.forEach((_, itemIndex) => add([...base, "quadrantLabels", itemIndex], "quadrantLabel", 64, { itemIndex, minLength: 1, sourcePaths: contexts }));
        block.items.forEach((_, itemIndex) => {
          const item = [...base, "items", itemIndex];
          const context = { itemIndex, sourcePaths: [[...item, "rationale"]] };
          add([...item, "label"], "label", 120, { ...context, minLength: 1 });
          grounded([...item, "rationale"], "rationale", false, { itemIndex });
          add([...item, "badge"], "badge", 48, { ...context, optional: true });
        });
        break;
      }
      case "subtree-diagram": grounded([...base, "caption"], "caption", true); break;
      case "visual-media":
        grounded([...base, "caption"], "caption", true);
        if (block.latex !== undefined || block.mediaKind === "equation") {
          add([...base, "latex"], "latex", 600, { optional: block.mediaKind !== "equation", minLength: block.mediaKind === "equation" ? 1 : 0,
            literal: true, sourcePaths: [[...base, "caption"]] });
        }
        block.categories?.forEach((_, columnIndex) => add([...base, "categories", columnIndex], "category", 64, { columnIndex, claimRole: "chart" }));
        block.series?.forEach((series, seriesIndex) => {
          add([...base, "series", seriesIndex, "name"], "seriesName", 80, { seriesIndex, minLength: 1, claimRole: "chart" });
          series.values.forEach((_, valueIndex) => add([...base, "series", seriesIndex, "values", valueIndex], "value", undefined,
            { seriesIndex, valueIndex, input: "finite-number", claimRole: "chart" }));
        });
        add([...base, "unit"], "unit", 32, { optional: true, claimRole: "chart" });
        add([...base, "sampleNote"], "sampleNote", 160, { optional: true, claimRole: "chart" });
        break;
    }
  });

  for (const [field, max] of [["openingHook", 400], ["overflowText", 2400], ["transitionToNext", 280]] as const) {
    add(["speakerNotes", field], field, max, { optional: true, claimRole: "notes" });
  }
  add(["speakerNotes", "estimatedSeconds"], "estimatedSeconds", undefined, { input: "duration", optional: true, claimRole: "notes" });
  for (const list of ["talkingPoints", "caveatsAndSources"] as const) {
    slide.speakerNotes[list].forEach((_, itemIndex) => add(["speakerNotes", list, itemIndex], list, list === "talkingPoints" ? 400 : 280,
      { itemIndex, noteList: list, claimRole: "notes" }));
  }
  return fields;
}

export interface SourceMetadataEntry {
  key: string;
  path: PitchSourcePath;
  labelKey: string;
  value: SourceDraftValue;
  blockIndex?: number;
  blockKind?: SlideBlock["kind"];
}
const atomicMetadata = new Set(["sourceRefs", "sourceHashes", "sourceTopicIds", "groundingWarnings", "highlightTopicIds"]);
function flattenSource(slide: PitchSlideV2, skipNotes: boolean): Map<string, { path: PitchSourcePath; value: unknown }> {
  const result = new Map<string, { path: PitchSourcePath; value: unknown }>();
  const visit = (value: unknown, path: PitchSourcePath) => {
    if (skipNotes && path[0] === "speakerNotes") return;
    if (value !== null && typeof value === "object" && !atomicMetadata.has(String(path.at(-1)))) {
      const entries = Object.entries(value);
      if (entries.length) {
        for (const [key, child] of entries) visit(child, [...path, Array.isArray(value) ? Number(key) : key]);
        return;
      }
    }
    if (path.length) result.set(pathKey(path), { path, value });
  };
  visit(slide, []);
  return result;
}
function fieldContext(slide: PitchSlideV2, path: PitchSourcePath): Pick<SourceMetadataEntry, "blockIndex" | "blockKind"> {
  return path[0] === "blocks" && typeof path[1] === "number" ? { blockIndex: path[1], blockKind: slide.blocks[path[1]]?.kind } : {};
}
function schemaLabel(path: PitchSourcePath): string {
  return [...path].reverse().find((part): part is string => typeof part === "string") ?? "content";
}

export function describePitchSourceMetadata(slide: PitchSlideV2): readonly SourceMetadataEntry[] {
  const fields = new Set(describePitchSourceFields(slide).map((field) => field.key));
  return [...flattenSource(slide, true)].filter(([key]) => !fields.has(key)).map(([key, { path, value }]) => ({
    key, path, labelKey: schemaLabel(path), value: displayValue(value), ...fieldContext(slide, path),
  }));
}

export function createPitchSourceDraft(target: PitchSlideTarget): PitchSourceDraft {
  const rawSnapshot = structuredClone(target.slide);
  const fields = describePitchSourceFields(rawSnapshot).filter((field) => !field.noteList);
  const rows = (list: PitchNoteList) => rawSnapshot.speakerNotes[list].map((text, sourceIndex) => ({ key: `${list}:source:${sourceIndex}`, sourceIndex, text }));
  return { target, rawSnapshot, fields, values: new Map(fields.map((field) => [field.key, { ...field.value }])),
    notesLists: { talkingPoints: rows("talkingPoints"), caveatsAndSources: rows("caveatsAndSources") } };
}
export function updatePitchSourceField(draft: PitchSourceDraft, key: string, value: SourceDraftValue): PitchSourceDraft {
  if (!draft.values.has(key)) return draft;
  const values = new Map(draft.values);
  values.set(key, { ...value });
  return { ...draft, values };
}
export function updatePitchNote(draft: PitchSourceDraft, list: PitchNoteList, key: string, text: string): PitchSourceDraft {
  return { ...draft, notesLists: { ...draft.notesLists, [list]: draft.notesLists[list].map((row) => row.key === key ? { ...row, text } : row) } };
}
export function appendPitchNote(draft: PitchSourceDraft, list: PitchNoteList): PitchSourceDraft {
  const used = new Set(draft.notesLists[list].map((row) => row.key));
  let index = 0;
  while (used.has(`${list}:new:${index}`)) index++;
  return { ...draft, notesLists: { ...draft.notesLists, [list]: [...draft.notesLists[list], { key: `${list}:new:${index}`, text: "" }] } };
}
export function removePitchNote(draft: PitchSourceDraft, list: PitchNoteList, key: string): PitchSourceDraft {
  return { ...draft, notesLists: { ...draft.notesLists, [list]: draft.notesLists[list].filter((row) => row.key !== key) } };
}
export function isPitchSourceDraftDirty(draft: PitchSourceDraft): boolean {
  return draft.fields.some((field) => {
    const value = draft.values.get(field.key) ?? field.value;
    return value.present !== field.value.present || value.text !== field.value.text;
  }) || (["talkingPoints", "caveatsAndSources"] as const).some((list) =>
    canonicalJson(draft.notesLists[list].map((row) => row.text)) !== canonicalJson(draft.rawSnapshot.speakerNotes[list]));
}

/** Explicit decimal syntax prevents empty, hexadecimal and underflow coercions. */
export function parsePitchSourceNumber(text: string): number | undefined {
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(text.split(/[eE]/)[0]))) return undefined;
  return value;
}
function assignField(slide: PitchSlideV2, field: SourceField, draft: SourceDraftValue, value: string | number | undefined): void {
  if (field.groundedPath && readPitchSourceValue(slide, field.groundedPath) === undefined) {
    if (!draft.present) return;
    const parent = readPitchSourceValue(slide, field.groundedPath.slice(0, -1)) as Record<string | number, unknown>;
    parent[field.groundedPath.at(-1)!] = { text: value, epistemic: "synthesis", sourceRefs: [] };
    return;
  }
  const parent = readPitchSourceValue(slide, field.path.slice(0, -1)) as Record<string | number, unknown>;
  if (draft.present) parent[field.path.at(-1)!] = value;
  else delete parent[field.path.at(-1)!];
}
function slidePatch(before: PitchSlideV2, after: PitchSlideV2): Partial<PitchSlideV2> {
  const patch: Partial<PitchSlideV2> = {};
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof PitchSlideV2>) {
    if (canonicalJson(before[key]) !== canonicalJson(after[key])) (patch as Record<string, unknown>)[key] = after[key];
  }
  return patch;
}

/** Called only by known manual-content writers; not by move/layout/evidence paths. */
export function describePitchManualChanges(previous: PitchSlideV2, patch: Partial<PitchSlideV2>): readonly PitchManualChange[] {
  const candidate = { ...previous, ...patch };
  const descriptors: PitchManualChange[] = [...describePitchSourceFields(previous)];
  previous.blocks.forEach((block, blockIndex) => {
    if (block.kind !== "bullets" && block.kind !== "timeline" && block.kind !== "quadrant") return;
    const field = block.kind === "quadrant" ? "quadrant" : "status";
    const context = block.kind === "quadrant" ? "rationale" : "detail";
    block.items.forEach((_, itemIndex) => descriptors.push({ path: ["blocks", blockIndex, "items", itemIndex, field],
      claimRole: "source-context", sourcePaths: [["blocks", blockIndex, "items", itemIndex, context]] }));
  });
  return descriptors.filter((field) => canonicalJson(readPitchSourceValue(previous, field.path)) !== canonicalJson(readPitchSourceValue(candidate, field.path)));
}

export function preparePitchSourceEdit(
  draft: PitchSourceDraft,
  liveDoc: MindmapDocument,
  messages: ManualEditMessages = DEFAULT_MANUAL_EDIT_MESSAGES,
): PitchSourceEditResult {
  if (liveDoc.activeSheetId !== draft.target.sheetId || !isPitchSlideTargetCurrent(draft.target, liveDoc) ||
    canonicalJson(draft.rawSnapshot) !== canonicalJson(draft.target.slide)) return { kind: "stale" };
  if (!isPitchSourceDraftDirty(draft)) return { kind: "unchanged" };
  const candidate = structuredClone(draft.rawSnapshot);
  const errors: SourceFieldError[] = [];
  for (const field of draft.fields) {
    const value = draft.values.get(field.key) ?? field.value;
    if (value.present === field.value.present && value.text === field.value.text) continue;
    const fail = (code: SourceFieldError["code"], message: string, limit?: number) => {
      errors.push({ key: field.key, path: field.path, code, message, ...(limit === undefined ? {} : { limit }) });
    };
    if (!value.present) {
      if (!field.optional || (field.value.present && !field.removable)) fail("required", "This field cannot be removed.");
      else assignField(candidate, field, value, undefined);
      continue;
    }
    if (field.input === "text") {
      if (value.text.length < (field.minLength ?? 0)) { fail("required", "This field requires text.", field.minLength); continue; }
      if (field.maxLength !== undefined && value.text.length > field.maxLength) { fail("too-long", "This field is too long.", field.maxLength); continue; }
      assignField(candidate, field, value, value.text);
    } else {
      const number = parsePitchSourceNumber(value.text);
      if (number === undefined) { fail("number", messages.invalidNumber ?? DEFAULT_MANUAL_EDIT_MESSAGES.invalidNumber!); continue; }
      if (field.input === "duration" && (!Number.isInteger(number) || number < 10 || number > 900)) {
        fail("duration", messages.invalidDuration ?? DEFAULT_MANUAL_EDIT_MESSAGES.invalidDuration!); continue;
      }
      assignField(candidate, field, value, number);
    }
  }
  for (const list of ["talkingPoints", "caveatsAndSources"] as const) {
    const rows = draft.notesLists[list];
    if (rows.length > 10) errors.push({ path: ["speakerNotes", list], code: "too-many", limit: 10, message: "This list has too many entries." });
    const max = list === "talkingPoints" ? 400 : 280;
    rows.forEach((row, index) => {
      if (row.text.length > max) errors.push({ key: row.key, path: ["speakerNotes", list, index], code: "too-long", limit: max, message: "This entry is too long." });
    });
    candidate.speakerNotes[list] = rows.map((row) => row.text);
  }
  if (errors.length) return { kind: "invalid", errors };
  const parsed = PitchSlideV2Schema.safeParse(candidate);
  if (!parsed.success) return { kind: "invalid", errors: parsed.error.issues.map((issue) => ({ key: pathKey(issue.path), path: issue.path, code: "schema", message: issue.message })) };
  const patch = slidePatch(draft.rawSnapshot, candidate);
  if (!Object.keys(patch).length) return { kind: "unchanged" };
  const manual = prepareManualPitchPatch(draft.rawSnapshot, patch, describePitchManualChanges(draft.rawSnapshot, patch), messages);
  if (manual.kind === "invalid") return { kind: "invalid", errors: [{ path: ["groundingWarnings"], code: manual.code, message: manual.message }] };
  const final = PitchSlideV2Schema.safeParse({ ...draft.rawSnapshot, ...manual.patch });
  if (!final.success) return { kind: "invalid", errors: final.error.issues.map((issue) => ({ key: pathKey(issue.path), path: issue.path, code: "schema", message: issue.message })) };
  return { kind: "ready", patch: manual.patch, ...(manual.verificationNotice ? { verificationNotice: manual.verificationNotice } : {}) };
}

export interface PitchProposalChange {
  key: string;
  path: PitchSourcePath;
  labelKey: string;
  category: "content" | "structure" | "verification" | "source";
  before: SourceDraftValue;
  after: SourceDraftValue;
  blockIndex?: number;
  blockKind?: SlideBlock["kind"];
  label?: string;
}
export interface ProposalChangeMessages { label?: (labelKey: string, path: PitchSourcePath) => string }
export function describePitchProposalChanges(
  before: PitchSlideV2, after: PitchSlideV2, messages?: ProposalChangeMessages,
): readonly PitchProposalChange[] {
  const old = flattenSource(before, true);
  const next = flattenSource(after, true);
  const labels = new Map([...describePitchSourceFields(before), ...describePitchSourceFields(after)].map((field) => [field.key, field.labelKey]));
  const changes: PitchProposalChange[] = [];
  for (const key of new Set([...old.keys(), ...next.keys()])) {
    const a = old.get(key);
    const b = next.get(key);
    if (canonicalJson(a?.value) === canonicalJson(b?.value)) continue;
    const path = b?.path ?? a!.path;
    const labelKey = labels.get(key) ?? schemaLabel(path);
    const category = path.some((part) => ["groundingWarnings", "groundingWarning", "epistemic", "headlineEpistemic", "placeholderPrompt"].includes(String(part))) ? "verification" :
      path.some((part) => ["sourceRefs", "sourceHashes", "sourceTopicIds", "citationId", "imageSourceUrl", "imageUrl", "imageResourceId", "resourceId", "rootTopicId", "highlightTopicIds"].includes(String(part))) ? "source" :
        ["kind", "id", "slideId", "archetype", "variant", "blocks", "items", "rows", "cells", "series", "categories", "values", "metric", "xAxis", "yAxis", "quadrantLabels"].includes(schemaLabel(path)) ? "structure" : "content";
    changes.push({ key, path, labelKey, category, before: displayValue(a?.value), after: displayValue(b?.value),
      ...fieldContext(b ? after : before, path), ...(messages?.label ? { label: messages.label(labelKey, path) } : {}) });
  }
  return changes;
}
