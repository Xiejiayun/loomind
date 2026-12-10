import React from "react";
import * as Popover from "@radix-ui/react-popover";
import { HelpCircle } from "lucide-react";
import { useEditorI18n } from "../i18n.js";

export const ShortcutsHelp: React.FC<{ isDark: boolean }> = ({ isDark }) => {
  const { t } = useEditorI18n();
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          aria-label={t.shortcuts.buttonTitle}
          title={t.shortcuts.buttonTitle}
          className="absolute bottom-3 left-3 z-30 flex h-8 w-8 items-center justify-center rounded-[7px] border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-surface)]/95 text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-border-strong)] hover:bg-[var(--lm-bg-elevated)] hover:text-[var(--lm-text-primary)] max-sm:hidden"
        >
          <HelpCircle className="h-3.5 w-3.5" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          data-editor-theme={isDark ? "dark" : "light"}
          className="lm-editor-theme z-50 max-h-[min(var(--radix-popover-content-available-height,calc(100dvh-24px)),calc(100dvh-24px))] w-64 overflow-y-auto rounded-[10px] border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] p-3.5 text-xs text-[var(--lm-text-primary)] shadow-2xl"
        >
          <div className="mb-2.5 text-[12px] font-semibold">{t.shortcuts.heading}</div>
          <div className="space-y-1.5">
            {t.shortcuts.items.map(([k, desc]) => (
              <div key={k} className="flex items-center justify-between gap-2">
                <span className="text-[var(--lm-text-secondary)]">{desc}</span>
                <kbd className="rounded border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--lm-text-primary)]">
                  {k}
                </kbd>
              </div>
            ))}
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};
