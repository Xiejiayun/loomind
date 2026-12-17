import { useCallback, useEffect, useState } from "react";

function installPresenterStyles(target: Document) {
  const viewport = document.querySelector('meta[name="viewport"]');
  if (viewport) target.head.appendChild(viewport.cloneNode(true));
  for (const sheet of document.styleSheets) {
    if (sheet.disabled || (sheet.href && new URL(sheet.href).origin !== location.origin)) continue;
    const style = target.createElement("style");
    if (sheet.ownerNode instanceof HTMLElement && sheet.ownerNode.nonce) style.nonce = sheet.ownerNode.nonce;
    style.media = sheet.media.mediaText;
    style.textContent = Array.from(sheet.cssRules)
      .filter(rule => rule.type !== CSSRule.IMPORT_RULE)
      .map(rule => rule.cssText).join("\n");
    target.head.appendChild(style);
  }
}

export function usePresenterWindow(title: string) {
  const [presenter, setPresenter] = useState<Window | null>(null);
  const [blocked, setBlocked] = useState(false);
  const open = () => {
    if (presenter && !presenter.closed) {
      presenter.focus();
      return;
    }
    const target = window.open("", "_blank", "popup,width=920,height=820,resizable=yes,scrollbars=yes");
    setBlocked(!target);
    if (!target) return;
    target.opener = null;
    target.document.title = title;
    target.document.documentElement.lang = document.documentElement.lang;
    target.document.body.style.cssText = "margin:0;background:#090d18;color:#f8fafc";
    installPresenterStyles(target.document);
    setPresenter(target);
  };
  const close = useCallback(() => {
    setPresenter(null);
    setBlocked(false);
  }, []);
  useEffect(() => {
    if (!presenter) return;
    const detach = () => setPresenter(current => current === presenter ? null : current);
    const shutdown = () => { if (!presenter.closed) presenter.close(); };
    presenter.addEventListener("pagehide", detach);
    window.addEventListener("pagehide", shutdown);
    return () => {
      window.removeEventListener("pagehide", shutdown);
      if (!presenter.closed) presenter.removeEventListener("pagehide", detach);
      shutdown();
    };
  }, [presenter]);
  return { presenter, blocked, open, close };
}
