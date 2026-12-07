import React from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEditorI18n } from "../i18n.js";

export interface EditorConfirmDialogProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  isDark?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}

export const EditorConfirmDialog: React.FC<EditorConfirmDialogProps> = ({
  open,
  title,
  description,
  confirmLabel,
  cancelLabel,
  danger = false,
  isDark = false,
  onConfirm,
  onClose,
}) => {
  const { locale, t } = useEditorI18n();
  const resolvedCancel = cancelLabel ?? (locale === "zh" ? "取消" : "Cancel");

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={`fixed inset-0 z-50 backdrop-blur-sm ${isDark ? "bg-black/60" : "bg-slate-950/35"}`}
        />
        <Dialog.Content
          data-editor-theme={isDark ? "dark" : "light"}
          className="lm-editor-theme fixed left-1/2 top-1/2 z-50 w-[420px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-5 text-[var(--lm-text-primary)] shadow-[0_24px_64px_rgba(0,0,0,0.45)] backdrop-blur-2xl"
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <Dialog.Title className="text-sm font-semibold text-[var(--lm-text-primary)]">
              {title}
            </Dialog.Title>
            <Dialog.Close
              aria-label={t.closeDialog}
              className="rounded-lg p-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="text-xs leading-relaxed text-[var(--lm-text-secondary)]">
            {description}
          </Dialog.Description>
          <div className="mt-4 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
            >
              {resolvedCancel}
            </button>
            <button
              type="button"
              onClick={() => {
                onConfirm();
                onClose();
              }}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                danger
                  ? "bg-red-600 text-white hover:bg-red-500"
                  : "bg-[var(--lm-button)] text-[var(--lm-button-text)] hover:bg-[var(--lm-button-hover)]"
              }`}
            >
              {confirmLabel}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
