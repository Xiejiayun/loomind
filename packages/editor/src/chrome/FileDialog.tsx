import { useRef, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEditorI18n } from "../i18n.js";

export function FileDialog({ title, description, isDark = false, onClose, children }: {
  title: string; description: string; isDark?: boolean; onClose: () => void; children: ReactNode;
}) {
  const { t } = useEditorI18n();
  const opener = useRef<HTMLElement | null>(null);
  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className={`fixed inset-0 z-50 backdrop-blur-md ${isDark ? "bg-black/62" : "bg-slate-950/38"}`} />
      <Dialog.Content
        data-editor-theme={isDark ? "dark" : "light"}
        className="lm-editor-theme fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[560px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[22px] border border-[var(--lm-border-strong)] bg-[var(--lm-bg-glass)] p-6 text-[var(--lm-text-primary)] shadow-[0_28px_72px_rgba(0,0,0,0.48)] backdrop-blur-2xl max-sm:p-4"
        onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={(event) => { if (opener.current?.isConnected) { event.preventDefault(); opener.current.focus(); } }}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <Dialog.Title className="text-base font-bold text-[var(--lm-text-primary)]">{title}</Dialog.Title>
            <Dialog.Description className="mt-1 text-xs leading-relaxed text-[var(--lm-text-secondary)]">{description}</Dialog.Description>
          </div>
          <Dialog.Close aria-label={t.closeDialog} className="rounded-lg p-1.5 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-sm:min-h-11 max-sm:min-w-11">
            <X className="mx-auto h-4 w-4" />
          </Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
