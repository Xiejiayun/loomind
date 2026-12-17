import { useEffect, useRef, useState } from "react";
import { ListChecks, X } from "lucide-react";
import { useI18n } from "../i18n.js";
import { PilotJournalPanel } from "./PilotJournalPanel.js";
import type { DecisionPilotJournal } from "./pilot-journal.js";

interface JournalProps { journal: DecisionPilotJournal; error?: string }

export function PilotJournalDialog({ journal, error, onClose }: JournalProps & { onClose: () => void }) {
  const { locale, t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const label = t.accountSettings.journal;
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);
  return <dialog ref={dialog} className="lm-modal lm-account-detail" aria-label={label} onClose={onClose}>
    <div className="lm-modal-inner">
      <div className="lm-modal-heading">
        <h2>{label}</h2>
        <button type="button" className="lm-icon-button-sm" aria-label={t.common.close} onClick={() => dialog.current?.close()}><X size={15}/></button>
      </div>
      <PilotJournalPanel journal={journal} locale={locale} externalError={error}/>
    </div>
  </dialog>;
}

/** Makes consent and deletion available while reading someone else's brief. */
export function PilotJournalControl({ journal, error }: JournalProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const label = t.accountSettings.journal;
  return <>
    <button ref={opener} type="button" className="lm-editor-nav-btn" title={label} aria-label={label} onClick={() => setOpen(true)}>
      <ListChecks size={14}/><span className="@max-[1480px]/toolbar:sr-only">{label}</span>
    </button>
    {open && <PilotJournalDialog journal={journal} error={error} onClose={() => {
      setOpen(false);
      opener.current?.focus();
    }}/>}
  </>;
}
