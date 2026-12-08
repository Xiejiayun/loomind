import { Check, ChevronDown, Languages, Moon, Sun } from "lucide-react";
import { useEffect, useId, useRef, useState, type MouseEvent } from "react";
import { getLocaleMeta, LOCALE_LIST, type Locale } from "@mindmap/core/i18n";
import { useI18n } from "./i18n.js";
import { AppLink } from "./navigation.js";

export type UiTheme = "dark" | "light";

export function LoomindMark({ size = 24 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      className="lm-brand-svg"
    >
      <rect
        x="2"
        y="2"
        width="28"
        height="28"
        rx="8.5"
        fill="currentColor"
        fillOpacity="0.06"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeOpacity="0.34"
      />
      <rect
        x="3.5"
        y="3.5"
        width="25"
        height="25"
        rx="7"
        stroke="currentColor"
        strokeWidth="0.6"
        strokeOpacity="0.14"
      />
      <text
        x="16"
        y="21.5"
        textAnchor="middle"
        fill="currentColor"
        fontFamily='"Instrument Serif", Georgia, "Times New Roman", serif'
        fontSize="16.5"
        fontStyle="italic"
        letterSpacing="-0.5"
      >
        Lm
      </text>
    </svg>
  );
}

export function Brand({ to = "/app", compact = false, onClick }: { to?: string; compact?: boolean; onClick?: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  const { t } = useI18n();
  return (
    <AppLink href={to} className={`lm-brand ${compact ? "lm-brand-compact" : ""}`} aria-label={t.common.brandHomeAria} onClick={onClick}>
      <LoomindMark size={compact ? 22 : 26} />
      <span className="lm-brand-wordmark">Loomind</span>
    </AppLink>
  );
}

export function ThemeToggle({ theme, toggle, compact = false }: { theme: UiTheme; toggle: () => void; compact?: boolean }) {
  const { t } = useI18n();
  const dark = theme === "dark";
  const label = dark ? t.common.switchToLight : t.common.switchToDark;
  return (
    <button
      type="button"
      className={compact ? "lm-icon-button-sm" : "lm-icon-button"}
      onClick={toggle}
      aria-label={label}
      title={label}
      aria-pressed={dark}
    >
      {dark ? <Sun size={compact ? 14 : 15} /> : <Moon size={compact ? 14 : 15} />}
    </button>
  );
}

export function LanguageToggle({
  compact = false,
  placement = "bottom",
}: {
  compact?: boolean;
  placement?: "bottom" | "top";
}) {
  const { locale, t, setLocale } = useI18n();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const currentMeta = getLocaleMeta(locale);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const handleSelect = (next: Locale) => {
    setLocale(next);
    setOpen(false);
    triggerRef.current?.focus();
  };

  return (
    <div ref={rootRef} className={`lm-lang-menu-wrap${open ? " is-open" : ""}`}>
      <button
        ref={triggerRef}
        type="button"
        className={compact ? "lm-icon-button-sm lm-lang-toggle" : "lm-icon-button lm-lang-toggle"}
        onClick={() => setOpen((prev) => !prev)}
        aria-label={t.common.switchLangAria}
        title={`${t.common.languageMenuTitle} · ${currentMeta.nativeName}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
      >
        {compact ? (
          <span className="lm-lang-short">{currentMeta.shortLabel}</span>
        ) : (
          <span className="lm-lang-trigger-inner">
            <Languages size={13} aria-hidden="true" />
            <span>{currentMeta.shortLabel}</span>
            <ChevronDown size={11} className="lm-lang-caret" aria-hidden="true" />
          </span>
        )}
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={t.common.languageMenuTitle}
          className={`lm-lang-menu ${placement === "top" ? "is-top" : "is-bottom"}${compact ? " is-compact" : ""}`}
        >
          {LOCALE_LIST.map((item) => {
            const active = item.code === locale;
            return (
              <button
                key={item.code}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                lang={item.htmlLang}
                className={`lm-lang-option${active ? " is-active" : ""}`}
                onClick={() => handleSelect(item.code)}
              >
                <span className="lm-lang-option-names">
                  <span className="lm-lang-option-native">{item.nativeName}</span>
                  {item.nativeName !== item.englishName && (
                    <span className="lm-lang-option-en">{item.englishName}</span>
                  )}
                </span>
                <span className="lm-lang-option-check" aria-hidden="true">
                  {active ? <Check size={13} /> : null}
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
