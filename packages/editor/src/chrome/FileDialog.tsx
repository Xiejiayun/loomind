import { useRef, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useEditorI18n } from "../i18n.js";

export function FileDialog({ title, description, onClose, children }: {
  title: string; description: string; onClose: () => void; children: ReactNode;
}) {
  const { t } = useEditorI18n();
  const opener = useRef<HTMLElement | null>(null);
  return <Dialog.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs" />
      <Dialog.Content className="fixed left-1/2 top-1/2 z-50 max-h-[90dvh] w-[560px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl max-sm:p-4"
        onOpenAutoFocus={() => { opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; }}
        onCloseAutoFocus={(event) => { if (opener.current?.isConnected) { event.preventDefault(); opener.current.focus(); } }}>
        <div className="mb-4 flex items-start justify-between gap-3">
          <div>
            <Dialog.Title className="text-base font-bold text-slate-900">{title}</Dialog.Title>
            <Dialog.Description className="mt-1 text-xs leading-relaxed text-slate-600">{description}</Dialog.Description>
          </div>
          <Dialog.Close aria-label={t.closeDialog} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 max-sm:min-h-11 max-sm:min-w-11">
            <X className="mx-auto h-4 w-4" />
          </Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
