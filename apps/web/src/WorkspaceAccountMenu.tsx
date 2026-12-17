import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Gauge, Globe, LogOut, Settings, ShieldCheck, SunMoon, Terminal, Trash2, X } from "lucide-react";
import { getLocaleMeta, LOCALE_LIST, type Locale } from "@mindmap/core/i18n";
import { useI18n } from "./i18n.js";
import type { DecisionPilotJournal } from "./sources/pilot-journal.js";
import type { ThemePreference } from "./ui.js";

export type AccountDialog = "plan" | "mcp" | "journal" | "delete";

export function WorkspaceAccountMenu({ email, open, onOpenChange, themePreference, onThemeChange, journal, onDialog, onLogout }: {
  email: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  themePreference: ThemePreference;
  onThemeChange: (theme: ThemePreference) => void;
  journal: DecisionPilotJournal;
  onDialog: (dialog: AccountDialog) => void;
  onLogout: () => Promise<void>;
}) {
  const { locale, t, setLocale } = useI18n();
  const labels = t.accountSettings;
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const [journalState, setJournalState] = useState<"journalOn" | "journalOff" | "journalUnknown" | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutError, setLogoutError] = useState("");

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const { signal } = controller;
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) onOpenChange(false);
    };
    document.addEventListener("pointerdown", outside, { capture: true, signal });
    document.addEventListener("focusin", outside, { signal });
    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      trigger.current?.focus({ preventScroll: true });
    }, { capture: true, signal });
    void journal.loadConfig().then((config) => {
      if (!signal.aborted) setJournalState(config.enabled ? "journalOn" : "journalOff");
    }, () => {
      if (!signal.aborted) setJournalState("journalUnknown");
    });
    return () => controller.abort();
  }, [open, onOpenChange, journal]);

  function close(dialog?: AccountDialog) {
    trigger.current?.focus({ preventScroll: true });
    onOpenChange(false);
    if (dialog) onDialog(dialog);
  }

  async function signOut() {
    setSigningOut(true);
    setLogoutError("");
    try {
      await onLogout();
    } catch (reason) {
      setLogoutError(reason instanceof Error ? reason.message : t.workspace.logoutFailed);
    } finally {
      setSigningOut(false);
    }
  }

  return <div ref={root} className="lm-sidebar-bottom">
    <button ref={trigger} type="button" className="lm-sidebar-account-btn" title={email}
      aria-expanded={open} aria-controls={open ? panelId : undefined} onClick={() => {
        setJournalState(null);
        onOpenChange(!open);
      }}>
      <span className="lm-account-avatar" aria-hidden="true">{email.slice(0, 1).toUpperCase()}</span>
      <span className="lm-account-identity"><strong>{email.split("@")[0]}</strong><small>{labels.title}</small></span>
      <Settings size={16} aria-hidden="true"/>
    </button>
    {open && <section id={panelId} className="lm-account-settings" aria-labelledby={`${panelId}-title`}>
      <div className="lm-settings-heading">
        <div className="lm-account-identity"><h2 id={`${panelId}-title`}>{labels.title}</h2><small title={email}>{email}</small></div>
        <button type="button" className="lm-icon-button-sm" aria-label={t.common.close} onClick={() => close()}><X size={15}/></button>
      </div>
      <div className="lm-settings-group">
        <label className="lm-settings-row">
          <Globe size={15} aria-hidden="true"/><span>{labels.language}</span>
          <span className="lm-settings-value" aria-hidden="true">{getLocaleMeta(locale).nativeName}</span><ChevronDown size={13} aria-hidden="true"/>
          <select aria-label={labels.language} value={locale} onChange={(event) => setLocale(event.target.value as Locale)}>
            {LOCALE_LIST.map((item) => <option key={item.code} value={item.code} lang={item.htmlLang}>{item.nativeName}</option>)}
          </select>
        </label>
        <label className="lm-settings-row">
          <SunMoon size={15} aria-hidden="true"/><span>{labels.appearance}</span>
          <span className="lm-settings-value" aria-hidden="true">{labels[themePreference]}</span><ChevronDown size={13} aria-hidden="true"/>
          <select aria-label={labels.appearance} value={themePreference} onChange={(event) => onThemeChange(event.target.value as ThemePreference)}>
            <option value="system">{labels.system}</option>
            <option value="light">{labels.light}</option>
            <option value="dark">{labels.dark}</option>
          </select>
        </label>
      </div>
      <div className="lm-settings-group">
        <button type="button" className="lm-settings-row" aria-haspopup="dialog" onClick={() => close("plan")}>
          <Gauge size={15} aria-hidden="true"/><span>{t.workspace.navPlanUsage}</span><ChevronRight size={13} aria-hidden="true"/>
        </button>
        <button type="button" className="lm-settings-row" aria-haspopup="dialog" onClick={() => close("mcp")}>
          <Terminal size={15} aria-hidden="true"/><span>{t.workspace.navMcp}</span><ChevronRight size={13} aria-hidden="true"/>
        </button>
        <button type="button" className="lm-settings-row" aria-haspopup="dialog" onClick={() => close("journal")}
          aria-label={labels.journal} aria-describedby={`${panelId}-device ${panelId}-status`}>
          <ShieldCheck size={15} aria-hidden="true"/>
          <span>{labels.journal}<small id={`${panelId}-device`}>{labels.deviceOnly}</small></span>
          <span className="lm-settings-value" id={`${panelId}-status`}>{journalState && labels[journalState]}</span>
          <ChevronRight size={13} aria-hidden="true"/>
        </button>
      </div>
      <div className="lm-settings-group">
        <button type="button" className="lm-settings-row" disabled={signingOut} aria-busy={signingOut} onClick={() => void signOut()}>
          <LogOut size={15} aria-hidden="true"/>{t.workspace.logoutTitle}
        </button>
        <button type="button" className="lm-settings-row" style={{ color: "#ef4444" }} aria-haspopup="dialog" onClick={() => close("delete")}>
          <Trash2 size={15} aria-hidden="true"/><span>{labels.deleteAccount}</span><ChevronRight size={13} aria-hidden="true"/>
        </button>
        {logoutError && <p className="lm-form-error" role="alert">{logoutError}</p>}
      </div>
    </section>}
  </div>;
}
