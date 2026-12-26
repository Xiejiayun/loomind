import type { ReactNode } from "react";
import { ChevronDown, ChevronUp, Sparkles, X } from "lucide-react";
import { useEditorI18n } from "../i18n.js";

export interface AiPanelControls {
  mobileSheetHeight?: "half" | "full";
  onToggleMobileSheetHeight?: () => void;
  onClose: () => void;
}

interface AiPanelHeaderProps extends AiPanelControls {
  readOnly?: boolean;
  trialRemaining?: number | null;
  children?: ReactNode;
}

export function AiPanelHeader({
  readOnly, trialRemaining, mobileSheetHeight, onToggleMobileSheetHeight, onClose, children,
}: AiPanelHeaderProps) {
  const { t } = useEditorI18n();
  const full = mobileSheetHeight === "full";
  const resizeLabel = full ? t.aiChat.sheetHalf : t.aiChat.sheetExpand;
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--lm-border-subtle)] px-3">
      <div className="flex min-w-0 items-center gap-1.5">
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--lm-iris)]" />
        <span className="truncate text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--lm-text-primary)]">
          {t.aiChat.title}
        </span>
        {readOnly ? (
          <span
            title={t.aiChat.readOnlyHint}
            className="inline-flex shrink-0 items-center rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-1.5 py-px text-[10px] font-medium text-[var(--lm-text-secondary)]"
          >
            {t.aiChat.readOnlyBadge}
          </span>
        ) : trialRemaining != null ? (
          <span className="inline-flex shrink-0 items-center rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2 py-px text-[10.5px] font-medium text-[var(--lm-text-primary)]">
            {t.aiChat.trialRemaining(trialRemaining)}
          </span>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {children}
        {onToggleMobileSheetHeight && (
          <button
            type="button"
            onClick={onToggleMobileSheetHeight}
            aria-label={resizeLabel}
            title={resizeLabel}
            className="inline-grid h-8 w-8 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] md:hidden"
          >
            {full ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
          </button>
        )}
        <button
          type="button"
          aria-label={t.aiChat.closeAria}
          onClick={onClose}
          className="inline-grid h-7 w-7 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:h-8 max-md:w-8"
        >
          <X className="h-3.5 w-3.5 max-md:h-4 max-md:w-4" />
        </button>
      </div>
    </div>
  );
}
