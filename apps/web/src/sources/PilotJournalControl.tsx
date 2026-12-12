import { useEffect, useRef, useState } from "react";
import { ListChecks } from "lucide-react";
import { useI18n } from "../i18n.js";
import { PilotJournalPanel } from "./PilotJournalPanel.js";
import type { DecisionPilotJournal } from "./pilot-journal.js";

/** Makes consent and deletion available while reading someone else's brief. */
export function PilotJournalControl({ journal, error }: { journal: DecisionPilotJournal; error?: string }) {
  const { locale, t } = useI18n();
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const label = locale.startsWith("zh") ? "本机任务日志" : "Local task journal";
  useEffect(() => {
    if (open && !dialog.current?.open) dialog.current?.showModal();
  }, [open]);
  return <>
    <button ref={opener} type="button" className="lm-editor-nav-btn" title={label} aria-label={label} onClick={() => setOpen(true)}>
      <ListChecks size={14}/><span className="max-xl:sr-only">{label}</span>
    </button>
    {open && <dialog ref={dialog} className="lm-modal" aria-label={label} onClose={() => {
      setOpen(false);
      opener.current?.focus();
    }}>
      <div className="lm-modal-inner">
        <div className="lm-modal-heading"><h2>{label}</h2>
          <button type="button" className="lm-secondary-button" onClick={() => dialog.current?.close()}>{t.common.close}</button>
        </div>
        <PilotJournalPanel journal={journal} locale={locale} externalError={error}/>
      </div>
    </dialog>}
  </>;
}
