import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AlertTriangle, X } from "lucide-react";
import { deleteAccount } from "./api.js";
import type { Session } from "./auth/shared.js";
import { clearAllOwnerAiChatCaches } from "./drafts/ai-chat.js";
import { useI18n } from "./i18n.js";
import { navigate } from "./navigation.js";
import { clearAllLocalOwnerData } from "./persistence.js";

export function DeleteAccountDialog({
  open,
  owner,
  email,
  onDeleted,
  onClose,
}: {
  open: boolean;
  owner: string;
  email: string;
  onDeleted: (guestSession: Session) => void;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const d = t.deleteAccountDialog;
  const dialog = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const descId = useId();
  const inputId = useId();
  const [confirmEmail, setConfirmEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const busyRef = useRef(false);

  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    if (open) {
      setConfirmEmail("");
      setError("");
      setBusy(false);
      busyRef.current = false;
      if (!node.open) node.showModal();
      window.setTimeout(() => inputRef.current?.focus(), 0);
    } else if (node.open) {
      node.close();
    }
  }, [open]);

  const emailMatches = confirmEmail.trim().toLowerCase() === email.trim().toLowerCase();

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current || !emailMatches) return;
    busyRef.current = true;
    setBusy(true);
    setError("");
    try {
      await deleteAccount(confirmEmail.trim());
      await Promise.allSettled([
        clearAllLocalOwnerData(owner),
        clearAllOwnerAiChatCaches(owner),
      ]);
      try {
        localStorage.removeItem(`loomind:space:${owner}`);
      } catch {
        // Ignore storage errors
      }
      busyRef.current = false;
      setBusy(false);
      dialog.current?.close();
      onDeleted({ user: null, expiresAt: null });
      navigate("/", true);
    } catch (reason) {
      busyRef.current = false;
      setBusy(false);
      setError(reason instanceof Error ? reason.message : d.failed);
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
      {open && (
        <form className="lm-modal-inner" onSubmit={(e) => void handleSubmit(e)}>
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">{d.eyebrow}</span>
              <h2 id={titleId}>{d.title}</h2>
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

          <p id={descId} className="lm-modal-description">
            <AlertTriangle size={14} style={{ display: "inline", verticalAlign: "-2px", marginRight: 6, color: "#ef4444" }} />
            {d.desc}
          </p>

          <label htmlFor={inputId}>{d.confirmLabel(email)}</label>
          <input
            id={inputId}
            ref={inputRef}
            type="email"
            autoComplete="off"
            value={confirmEmail}
            onChange={(e) => {
              setConfirmEmail(e.target.value);
              if (error) setError("");
            }}
            placeholder={email}
            disabled={busy}
          />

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
              type="submit"
              className="lm-danger-button is-solid"
              disabled={busy || !emailMatches}
            >
              {busy ? d.deletingBtn : d.confirmBtn}
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
