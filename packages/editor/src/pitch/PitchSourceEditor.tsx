import { useId, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronDown, Plus, Trash2, X } from "lucide-react";
import type { MindmapDocument, PitchSlideV2 } from "@loomind/core";
import { isImeComposingEvent } from "../chrome/input-guards.js";
import { useEditorI18n } from "../i18n.js";
import type { PitchSlideTarget } from "./source-target.js";
import {
  appendPitchNote, createPitchSourceDraft, describePitchSourceFields, describePitchSourceMetadata,
  isPitchSourceDraftDirty, preparePitchSourceEdit, removePitchNote, updatePitchNote, updatePitchSourceField,
  type PitchSourceDraft, type SourceField, type SourceFieldError,
} from "./source-edit-model.js";
import { SourceValue, SpeakerScriptView } from "./SpeakerScriptPreview.js";

export interface PitchSourceEditorProps {
  target: PitchSlideTarget;
  initialMode: "edit" | "view";
  readLiveDocument: () => MindmapDocument;
  onCommit: (patch: Partial<PitchSlideV2>, target: PitchSlideTarget, verificationNotice?: string) => { ok: true } | { ok: false; message: string };
  onClose: () => void;
  returnFocusTo: HTMLElement | null;
  fallbackFocusTo?: HTMLElement | null;
  initialSection?: "slide" | "notes";
  disabledReason?: string;
  viewNotice?: string;
  isDark: boolean;
}

const pathKey = (path: readonly (string | number)[]) => path.join(".");
const sectionKey = (path: readonly (string | number)[]) => path[0] === "blocks" ? `block:${path[1]}` : path[0] === "speakerNotes" ? "notes" : "slide";
type NoteList = "talkingPoints" | "caveatsAndSources";

export default function PitchSourceEditor({
  target, initialMode, readLiveDocument, onCommit, onClose, returnFocusTo, fallbackFocusTo,
  initialSection = "slide", disabledReason, viewNotice, isDark,
}: PitchSourceEditorProps) {
  const { t } = useEditorI18n();
  const messages = t.pitch.sourceEditor;
  const sessionTarget = useRef(target).current;
  const [draft, setDraft] = useState(() => initialMode === "edit" ? createPitchSourceDraft(sessionTarget) : null);
  const [viewFields] = useState(() => initialMode === "view" ? describePitchSourceFields(sessionTarget.slide) : []);
  const [metadata] = useState(() => describePitchSourceMetadata(sessionTarget.slide));
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set([initialSection]));
  const [errors, setErrors] = useState<readonly SourceFieldError[]>([]);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const composingRef = useRef(false);
  const panelRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const keepEditingRef = useRef<HTMLButtonElement>(null);
  const sessionId = useId();
  const fields = draft?.fields ?? viewFields;
  const editable = draft !== null;
  const blocked = Boolean(disabledReason);
  const dirty = Boolean(draft && isPitchSourceDraftDirty(draft));
  const buttonClass = "inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-current/20 px-3 py-2 text-sm font-medium hover:bg-indigo-500/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-500 disabled:cursor-not-allowed disabled:opacity-45";
  const inputClass = `w-full min-w-0 rounded-lg border px-3 py-2 text-sm outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 ${isDark ? "border-white/20 bg-slate-950 text-white" : "border-slate-300 bg-white text-slate-950"}`;

  const updateDraft = (update: (current: PitchSourceDraft) => PitchSourceDraft) => {
    if (!editable || blocked) return;
    setDraft((current) => current && update(current));
    // Save errors describe the previous draft; note row indexes may also shift.
    // The next explicit save validates the complete updated draft again.
    setErrors([]);
    setSaveError(null);
  };
  const requestClose = () => {
    if (composingRef.current) return;
    if (!dirty) { onClose(); return; }
    setConfirmDiscard(true);
    requestAnimationFrame(() => keepEditingRef.current?.focus());
  };
  const focusPath = (path: readonly (string | number)[]) => {
    const section = path[0] === "groundingWarnings" || metadata.some((entry) => pathKey(entry.path) === pathKey(path)) ? "source" : sectionKey(path);
    setExpanded((previous) => new Set([...previous, section]));
    requestAnimationFrame(() => {
      const wrappers = panelRef.current?.querySelectorAll<HTMLElement>("[data-pitch-source-path]");
      const wrapper = Array.from(wrappers ?? []).find((node) => node.dataset.pitchSourcePath === pathKey(path));
      const control = wrapper?.querySelector<HTMLElement>("[data-pitch-source-input], button")
        ?? (wrapper?.tabIndex === -1 && section === "source" ? wrapper : panelRef.current?.querySelector<HTMLElement>(`[data-pitch-source-section="${section}"]`));
      control?.focus({ preventScroll: true });
      (wrapper ?? control)?.scrollIntoView({ block: "nearest" });
    });
  };
  const errorText = (error: SourceFieldError) => {
    switch (error.code) {
      case "number": return messages.invalidNumber;
      case "duration": return messages.invalidDuration;
      case "required": return messages.requiredField;
      case "too-long": return messages.tooLong(error.limit ?? 0);
      case "too-many": return messages.tooMany(error.limit ?? 10);
      case "warning-capacity": return messages.warningCapacity;
      default: return messages.invalidField;
    }
  };
  const save = () => {
    if (!draft || blocked || composingRef.current) return;
    setConfirmDiscard(false);
    const prepared = preparePitchSourceEdit(draft, readLiveDocument(), {
      verificationNotice: messages.manualNotice, warningCapacity: messages.warningCapacity,
      invalidNumber: messages.invalidNumber, invalidDuration: messages.invalidDuration,
    });
    if (prepared.kind === "unchanged") { onClose(); return; }
    if (prepared.kind === "stale") { setSaveError(t.rejections.STALE_PITCH_EDIT); return; }
    if (prepared.kind === "invalid") {
      setErrors(prepared.errors);
      const capacity = prepared.errors.find((error) => error.code === "warning-capacity");
      setSaveError(capacity ? errorText(capacity) : messages.validationSummary(prepared.errors.length));
      if (prepared.errors[0]) focusPath(prepared.errors[0].path);
      return;
    }
    const result = onCommit(prepared.patch, sessionTarget, prepared.verificationNotice);
    if (result.ok) onClose();
    else setSaveError(result.message || messages.saveRejected);
  };
  const fieldLabel = (field: SourceField) => {
    const context: string[] = [];
    if (field.itemIndex !== undefined) context.push(messages.item(field.itemIndex + 1));
    if (field.rowIndex !== undefined) context.push(messages.row(field.rowIndex + 1));
    if (field.columnIndex !== undefined) context.push(messages.column(field.columnIndex + 1));
    if (field.seriesIndex !== undefined) context.push(messages.series(field.seriesIndex + 1));
    if (field.valueIndex !== undefined) context.push(messages.value(field.valueIndex + 1));
    context.push(messages.fields[field.labelKey] ?? messages.sourceSection);
    return context.join(" · ");
  };
  const metadataPositions = (path: readonly (string | number)[]) => path.flatMap((part, index) => {
    if (typeof part !== "number" || path[index - 1] === "blocks") return [];
    const parent = path[index - 1];
    const label = parent === "rows" ? messages.row : parent === "columns" || parent === "cells" ? messages.column
      : parent === "series" ? messages.series : parent === "values" || parent === "categories" ? messages.value : messages.item;
    return [label(part + 1)];
  });
  const renderField = (field: SourceField) => {
    const value = draft?.values.get(field.key) ?? field.value;
    const fieldErrors = errors.filter((error) => error.key === field.key || pathKey(error.path) === pathKey(field.path));
    const id = `${sessionId}-${field.key}`;
    const label = fieldLabel(field);
    const absent = !value.present;
    const removable = field.optional && (field.removable || !field.value.present);
    return (
      <div key={field.key} data-pitch-source-path={pathKey(field.path)} data-presence={absent ? "absent" : value.text === "" ? "empty" : "value"} className="min-w-0 space-y-1.5">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <label htmlFor={editable && !absent ? id : undefined} className="text-xs font-semibold [overflow-wrap:anywhere]">{label}</label>
          {editable && field.optional && (absent || removable) && (
            <button type="button" className={buttonClass} disabled={blocked} data-pitch-source-action={absent ? "add-field" : "remove-field"}
              onClick={() => updateDraft((current) => updatePitchSourceField(current, field.key, { ...value, present: absent }))}>
              {absent ? messages.addField : messages.removeField}
            </button>
          )}
        </div>
        {editable && !absent ? (
          <>
            {field.input === "text" ? (
              <textarea id={id} data-pitch-source-input="" value={value.text} rows={field.maxLength && field.maxLength > 600 ? 6 : 3}
                readOnly={blocked} className={inputClass} aria-invalid={fieldErrors.length > 0 || undefined}
                aria-describedby={fieldErrors.length ? `${id}-error` : undefined}
                onChange={(event) => { const text = event.currentTarget.value; updateDraft((current) => updatePitchSourceField(current, field.key, { present: true, text })); }} />
            ) : (
              <input id={id} data-pitch-source-input="" type="text" inputMode="decimal" value={value.text} readOnly={blocked}
                className={inputClass} aria-invalid={fieldErrors.length > 0 || undefined} aria-describedby={fieldErrors.length ? `${id}-error` : undefined}
                onChange={(event) => { const text = event.currentTarget.value; updateDraft((current) => updatePitchSourceField(current, field.key, { present: true, text })); }} />
            )}
            {field.maxLength !== undefined && <div className={`text-right text-xs ${value.text.length > field.maxLength ? "text-red-500" : "opacity-60"}`}>{value.text.length} / {field.maxLength}</div>}
          </>
        ) : <SourceValue value={value} />}
        {fieldErrors.length > 0 && <p id={`${id}-error`} className="text-sm text-red-600 dark:text-red-300">{fieldErrors.map(errorText).join(" ")}</p>}
      </div>
    );
  };
  const renderNotesList = (list: NoteList) => {
    if (!draft) return null;
    const rows = draft.notesLists[list];
    const limit = list === "talkingPoints" ? 400 : 280;
    const title = list === "talkingPoints" ? t.pitch.talkingPointsLabel : t.pitch.caveatsLabel;
    const focusNote = (index: number) => requestAnimationFrame(() => {
      const container = panelRef.current?.querySelector<HTMLElement>(`[data-pitch-notes-list="${list}"]`);
      const inputs = container?.querySelectorAll<HTMLTextAreaElement>("textarea");
      if (inputs?.length) inputs[Math.min(Math.max(0, index), inputs.length - 1)].focus();
      else container?.querySelector<HTMLButtonElement>('[data-pitch-source-action="add-note"]')?.focus();
    });
    return (
      <fieldset key={list} data-pitch-notes-list={list} className="min-w-0 space-y-3">
        <legend className="mb-2 text-sm font-semibold">{title}</legend>
        {rows.length === 0 && <p className="text-sm italic opacity-65">{t.pitch.scriptPreview.emptyList}</p>}
        {rows.map((row, index) => {
          const path = ["speakerNotes", list, index];
          const rowErrors = errors.filter((error) => pathKey(error.path) === pathKey(path));
          const id = `${sessionId}-${list}-${row.key}`;
          return (
            <div key={row.key} data-pitch-source-path={pathKey(path)} data-presence={row.text === "" ? "empty" : "value"} className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor={id} className="text-xs font-semibold">{messages.item(index + 1)}</label>
                <button type="button" className={buttonClass} disabled={blocked} aria-label={messages.removeItem(index + 1)} data-pitch-source-action="remove-note"
                  onClick={() => { updateDraft((current) => removePitchNote(current, list, row.key)); focusNote(index); }}><Trash2 className="h-4 w-4" /></button>
              </div>
              <textarea id={id} data-pitch-source-input="" rows={3} value={row.text} readOnly={blocked} className={inputClass}
                aria-invalid={rowErrors.length > 0 || undefined} aria-describedby={rowErrors.length ? `${id}-error` : undefined}
                onChange={(event) => { const text = event.currentTarget.value; updateDraft((current) => updatePitchNote(current, list, row.key, text)); }} />
              <div className={`text-right text-xs ${row.text.length > limit ? "text-red-500" : "opacity-60"}`}>{row.text.length} / {limit}</div>
              {rowErrors.length > 0 && <p id={`${id}-error`} className="text-sm text-red-600 dark:text-red-300">{rowErrors.map(errorText).join(" ")}</p>}
            </div>
          );
        })}
        <button type="button" className={buttonClass} disabled={blocked || rows.length >= 10} data-pitch-source-action="add-note"
          onClick={() => { updateDraft((current) => appendPitchNote(current, list)); focusNote(rows.length); }}><Plus className="h-4 w-4" />{messages.addItem}</button>
      </fieldset>
    );
  };
  const renderNotes = () => {
    if (!draft) return <SpeakerScriptView notes={sessionTarget.slide.speakerNotes} isDark={isDark} />;
    return ["openingHook", "talkingPoints", "overflowText", "transitionToNext", "caveatsAndSources", "estimatedSeconds"].map((key) => {
      if (key === "talkingPoints" || key === "caveatsAndSources") return renderNotesList(key);
      const field = fields.find((value) => value.path[0] === "speakerNotes" && value.path[1] === key);
      return field ? renderField(field) : null;
    });
  };
  const groups = [
    { key: "slide", title: messages.slideSection },
    ...sessionTarget.slide.blocks.map((block, index) => ({ key: `block:${index}`, title: messages.blockSection(index + 1, messages.blocks[block.kind] ?? block.kind), blockIndex: index })),
    { key: "notes", title: t.pitch.notesTab },
    { key: "source", title: messages.sourceSection },
  ];

  return (
    <Dialog.Root open onOpenChange={(open) => { if (!open) requestClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[90] bg-black/50" />
        <Dialog.Content ref={panelRef} aria-modal="true" data-pitch-source-editor="" data-mode={editable ? "edit" : "view"} data-editor-theme={isDark ? "dark" : "light"}
          className={`lm-editor-theme fixed inset-y-0 right-0 z-[91] flex h-[100dvh] w-full max-w-2xl flex-col overflow-hidden shadow-2xl outline-none ${isDark ? "bg-[#101420] text-slate-100" : "bg-white text-slate-900"}`}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            headingRef.current?.focus();
            if (initialSection === "notes") requestAnimationFrame(() => {
              const heading = panelRef.current?.querySelector<HTMLButtonElement>('[data-pitch-source-section="notes"]');
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView({ block: "start" });
            });
          }}
          onCloseAutoFocus={(event) => { event.preventDefault(); const destination = returnFocusTo?.isConnected ? returnFocusTo : fallbackFocusTo; if (destination?.isConnected) destination.focus({ preventScroll: true }); }}
          onEscapeKeyDown={(event) => { event.preventDefault(); if (!isImeComposingEvent(event, composingRef.current)) requestClose(); }}
          onPointerDownOutside={(event) => { event.preventDefault(); requestClose(); }}
          onCompositionStartCapture={() => { composingRef.current = true; }} onCompositionEndCapture={() => { composingRef.current = false; }}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (isImeComposingEvent(event, composingRef.current)) return;
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter") { event.preventDefault(); save(); }
            else if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
          }}>
          <div className="shrink-0 border-b border-current/15 px-4 pb-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-6">
            <div className="flex items-start justify-between gap-3">
              <Dialog.Title ref={headingRef} tabIndex={-1} className="text-base font-bold outline-none [overflow-wrap:anywhere]">
                {editable ? messages.title(sessionTarget.slideIndex + 1) : messages.viewTitle(sessionTarget.slideIndex + 1)}
              </Dialog.Title>
              <button type="button" className={buttonClass} aria-label={t.closeDialog} onClick={requestClose}><X className="h-4 w-4" /></button>
            </div>
            <Dialog.Description className="mt-2 text-xs opacity-70">{editable ? messages.description : messages.viewDescription}</Dialog.Description>
            {!editable && viewNotice && <p role="status" className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-sm">{viewNotice}</p>}
          </div>
          <form className="flex min-h-0 flex-1 flex-col" onSubmit={(event) => { event.preventDefault(); save(); }}>
            <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-4 py-4 text-sm sm:px-6">
              {groups.map((group) => {
                const open = expanded.has(group.key);
                const bodyId = `${sessionId}-${group.key}`;
                return (
                  <section key={group.key} data-pitch-source-group={group.key} data-pitch-source-block-index={"blockIndex" in group ? group.blockIndex : undefined}
                    className="min-w-0 rounded-xl border border-current/15">
                    <h3><button type="button" data-pitch-source-section={group.key} aria-expanded={open} aria-controls={bodyId} className="flex min-h-12 w-full min-w-0 items-center justify-between gap-3 rounded-xl px-3 py-3 text-left text-sm font-semibold focus-visible:outline-2 focus-visible:outline-indigo-500"
                      onClick={() => setExpanded((previous) => { const next = new Set(previous); if (next.has(group.key)) next.delete(group.key); else next.add(group.key); return next; })}>
                      <span className="[overflow-wrap:anywhere]">{group.title}</span><ChevronDown className={`h-4 w-4 shrink-0 ${open ? "rotate-180" : ""}`} />
                    </button></h3>
                    {open && <div id={bodyId} className="min-w-0 space-y-5 border-t border-current/10 p-3 sm:p-4">
                      {group.key === "notes" ? renderNotes() : group.key === "source" ? metadata.map((field) => (
                        <div key={field.key} tabIndex={-1} data-pitch-source-path={pathKey(field.path)} className="min-w-0 space-y-1.5 focus-visible:outline-2 focus-visible:outline-indigo-500">
                          <h4 className="text-xs font-semibold [overflow-wrap:anywhere]">{[
                            ...(field.blockIndex !== undefined ? [messages.blockSection(field.blockIndex + 1, messages.blocks[field.blockKind ?? ""] ?? "")] : []),
                            ...metadataPositions(field.path), messages.fields[field.labelKey] ?? messages.sourceSection,
                          ].join(" · ")}</h4>
                          <SourceValue value={field.value} />
                        </div>
                      )) : fields.filter((field) => sectionKey(field.path) === group.key).map(renderField)}
                    </div>}
                  </section>
                );
              })}
            </div>
            <div className="shrink-0 space-y-3 border-t border-current/15 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6">
              {editable && disabledReason ? <p role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">{disabledReason}</p>
                : saveError && <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm">{saveError}</p>}
              {confirmDiscard ? (
                <div role="alert" className="space-y-3">
                  <p className="text-sm">{messages.discardPrompt}</p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button ref={keepEditingRef} type="button" className={buttonClass} onClick={() => setConfirmDiscard(false)}>{messages.keepEditing}</button>
                    <button type="button" className={buttonClass} data-pitch-source-action="discard" onClick={onClose}>{messages.discard}</button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" className={buttonClass} data-pitch-source-action="cancel" onClick={requestClose}>{editable ? t.cancel : t.pitch.closePanel}</button>
                  {editable && <button type="submit" disabled={blocked} data-pitch-source-action="save" className={`${buttonClass} border-indigo-600 bg-indigo-600 text-white hover:bg-indigo-500`}>{messages.save}</button>}
                </div>
              )}
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
