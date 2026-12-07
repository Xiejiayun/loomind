import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "./i18n.js";

export interface ConfirmDialogProps {
  open: boolean;
  eyebrow: string;
  title: string;
  description: string;
  confirmLabel: string;
  busyLabel: string;
  checkboxLabel?: string;
  checkboxChecked?: boolean;
  onCheckboxChange?: (checked: boolean) => void;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  eyebrow,
  title,
  description,
  confirmLabel,
  busyLabel,
  checkboxLabel,
  checkboxChecked = false,
  onCheckboxChange,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const { t } = useI18n();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const descId = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) {
      setError("");
      setBusy(false);
      busyRef.current = false;
      if (!node.open) node.showModal();
    } else if (node.open) {
      node.close();
    }
  }, [open]);

  async function handleConfirm() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await onConfirm();
      busyRef.current = false;
      setBusy(false);
      if (dialog.current?.open) dialog.current.close();
      else onClose();
    } catch (reason) {
      busyRef.current = false;
      setBusy(false);
      setError(reason instanceof Error ? reason.message : t.mapList.actionFailed);
    }
  }

  return (
    <dialog
      ref={dialog}
      className="lm-modal lm-confirm-modal"
      aria-labelledby={titleId}
      aria-describedby={descId}
      onCancel={(event) => { if (busyRef.current) event.preventDefault(); }}
      onClick={(event) => { if (!busyRef.current && event.target === dialog.current) dialog.current?.close(); }}
      onClose={() => { if (!busyRef.current) onClose(); }}
    >
      <div className="lm-modal-inner">
        <div className="lm-modal-heading">
          <div>
            <span className="lm-eyebrow">{eyebrow}</span>
            <h2 id={titleId}>{title}</h2>
          </div>
          <button
            type="button"
            className="lm-icon-button-sm"
            aria-label={t.common.close}
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            <X size={15} />
          </button>
        </div>

        <p id={descId} className="lm-modal-description">{description}</p>

        {checkboxLabel && onCheckboxChange && (
          <label className="lm-confirm-checkbox">
            <input
              type="checkbox"
              checked={checkboxChecked}
              disabled={busy}
              onChange={(event) => onCheckboxChange(event.target.checked)}
            />
            <span>{checkboxLabel}</span>
          </label>
        )}

        {error && <p className="lm-form-error" role="alert">{error}</p>}

        <div className="lm-modal-actions">
          <button
            type="button"
            className="lm-secondary-button"
            disabled={busy}
            onClick={() => dialog.current?.close()}
          >
            {t.common.cancel}
          </button>
          <button
            type="button"
            className="lm-danger-button is-solid"
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy ? busyLabel : confirmLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}
