import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import type { AiSourceTaskSession } from "@mindmap/editor";
import { useI18n } from "../i18n.js";
import { NamedSourcePanel } from "./NamedSourcePanel.js";
import { buildSourceTaskSession, createNamedSource, type NamedSourceDraft } from "./preflight.js";

/** Editing sources only prepares a session. The host persists it and decides when to generate. */
export function SourceTaskDialog({ mapId, onSubmit, onClose, children }: {
  mapId: string;
  onSubmit: (session: AiSourceTaskSession) => void | Promise<void>;
  onClose: () => void;
  children?: ReactNode;
}) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const closed = useRef(false);
  const submitting = useRef(false);
  const titleId = useId();
  const questionId = useId();
  const [prompt, setPrompt] = useState("");
  const [drafts, setDrafts] = useState<NamedSourceDraft[]>(() => [createNamedSource()]);
  const [mode, setMode] = useState<"sources_only" | "sources_plus_web">("sources_only");
  const [busy, setBusy] = useState(false);
  const [pendingFiles, setPendingFiles] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    closed.current = false;
    const node = dialog.current;
    if (node && !node.open) node.showModal();
    return () => { closed.current = true; if (node?.open) node.close(); };
  }, []);

  function close() {
    if (submitting.current) return;
    closed.current = true;
    dialog.current?.close();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submitting.current || pendingFiles > 0) return;
    submitting.current = true;
    setBusy(true);
    setError("");
    try {
      const session = await buildSourceTaskSession(drafts, prompt, mapId, mode);
      if (closed.current) return;
      await onSubmit(session);
      if (!closed.current) dialog.current?.close();
    } catch (reason) {
      if (closed.current) return;
      const message = reason instanceof Error ? reason.message : "";
      setError(message === "SOURCE_STORAGE_UNAVAILABLE" ? t.sources.storageError
        : message.includes("BUDGET") ? t.sources.tooLarge : message.startsWith("SOURCE_")
          ? t.sources.invalid : t.home.createError);
    } finally {
      submitting.current = false;
      if (!closed.current) setBusy(false);
    }
  }

  return <dialog ref={dialog} className="lm-modal lm-source-task-modal" aria-labelledby={titleId}
    onCancel={(event) => { if (submitting.current) event.preventDefault(); }}
    onClose={() => { closed.current = true; onClose(); }}>
    <form className="lm-modal-inner" onSubmit={(event) => void submit(event)}>
      <div className="lm-modal-heading">
        <h2 id={titleId}>{t.sources.dialogTitle}</h2>
        <button type="button" className="lm-icon-button-sm" aria-label={t.common.close} disabled={busy} onClick={close}><X size={15}/></button>
      </div>
      <p className="lm-modal-description">{t.sources.dialogDescription}</p>
      <label htmlFor={questionId}>{t.sources.question}</label>
      <textarea id={questionId} value={prompt} maxLength={2_000} disabled={busy}
        onChange={(event) => setPrompt(event.target.value)} placeholder={t.sources.question} required/>
      <NamedSourcePanel drafts={drafts} onChange={setDrafts} onPendingChange={setPendingFiles} mode={mode} onModeChange={setMode} query={prompt} disabled={busy}/>
      {children}
      {error && <p className="lm-form-error" role="alert">{error}</p>}
      <div className="lm-modal-actions">
        <button type="button" className="lm-secondary-button" disabled={busy} onClick={close}>{t.common.cancel}</button>
        <button type="submit" className="lm-primary-button" disabled={busy || pendingFiles > 0}>{t.sources.saveTask}</button>
      </div>
    </form>
  </dialog>;
}
