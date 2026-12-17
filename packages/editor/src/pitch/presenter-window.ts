import { useCallback, useEffect, useState } from "react";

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
    for (const source of document.querySelectorAll('style,link[rel="stylesheet"]')) {
      const clone = source.cloneNode(true) as HTMLElement;
      if (source instanceof HTMLLinkElement) clone.setAttribute("href", source.href);
      target.document.head.appendChild(clone);
    }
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
