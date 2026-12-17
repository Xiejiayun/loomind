import { useCallback, useEffect, useRef, useState } from "react";
import { getLocale } from "@mindmap/core/i18n";
import { getWebMessages } from "../i18n.js";
import type { Session } from "./shared.js";

export async function authRequest<T>(route: string, method: "POST" | "GET" = "POST", body?: unknown): Promise<T> {
  const t = getWebMessages().login;
  let response: Response;
  try {
    response = await fetch(`/api/auth/${route}`, {
      method, credentials: "same-origin", cache: "no-store", signal: AbortSignal.timeout(15_000),
      headers: { "X-Loomind-Locale": getLocale(), ...(body !== undefined && { "Content-Type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new Error(t.authConnectError);
  }
  const data = await response.json().catch(() => { throw new Error(t.authUnavailableError); });
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : t.authFailedError);
  return data;
}

export function useSession() {
  const [session, setSession] = useState<Session>();
  const [sessionError, setSessionError] = useState("");
  const [sourceCleanupError, setSourceCleanupError] = useState("");
  const previousOwner = useRef<string | null>(null);
  const pendingSourceCleanup = useRef(new Set<string>());
  const cleaningSources = useRef(false);
  const version = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);

  const retrySourceCleanup = useCallback(async () => {
    if (cleaningSources.current || !pendingSourceCleanup.current.size) return;
    cleaningSources.current = true;
    try {
      const [
        { clearOwnerSourceTasks },
        { clearOwnerDecisionPilotJournal },
        { clearOwnerProposalRecovery },
        { clearOwnerSyncedAiChatCaches },
      ] = await Promise.all([
        import("../sources/storage.js"),
        import("../sources/pilot-journal.js"),
        import("../sources/proposal-recovery.js"),
        import("../drafts/ai-chat.js"),
      ]);
      for (const owner of pendingSourceCleanup.current) {
        // Attempt every partition even if one database is unavailable; retry the
        // owner on any failure. A source-cache failure must not retain pilot data.
        const results = await Promise.allSettled([
          clearOwnerSourceTasks(owner),
          clearOwnerDecisionPilotJournal(owner),
          clearOwnerProposalRecovery(owner),
          clearOwnerSyncedAiChatCaches(owner),
        ]);
        if (results.some((result) => result.status === "rejected")) throw new Error("LOCAL_CLEANUP_FAILED");
        pendingSourceCleanup.current.delete(owner);
      }
      setSourceCleanupError("");
    } catch {
      setSourceCleanupError(getWebMessages().sources.cleanupError);
    } finally { cleaningSources.current = false; }
  }, []);

  useEffect(() => {
    const owner = session?.user?.id ?? null;
    if (previousOwner.current && previousOwner.current !== owner) {
      pendingSourceCleanup.current.add(previousOwner.current);
      // Session invalidation succeeds independently of optional browser storage.
      // Both logout controls and refreshed sessions use this same cleanup path.
      void retrySourceCleanup();
    }
    previousOwner.current = owner;
  }, [session, retrySourceCleanup]);

  const refresh = useCallback(async () => {
    void retrySourceCleanup();
    const requestVersion = ++version.current;
    try {
      const next = await authRequest<Session>("session", "GET");
      if (requestVersion === version.current) { setSession(next); setSessionError(""); }
    } catch {
      if (requestVersion !== version.current) return;
      setSessionError(getWebMessages().login.sessionCheckError);
      setSession((previous) => previous && (!previous.expiresAt || previous.expiresAt > Date.now()) ? previous : { user: null, expiresAt: null });
    }
  }, [retrySourceCleanup]);

  useEffect(() => {
    let lastFocusRefreshAt = 0;
    const refreshOnFocus = () => {
      const now = Date.now();
      if (now - lastFocusRefreshAt < 15_000) return;
      lastFocusRefreshAt = now;
      void refresh();
    };
    void refresh();
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("loomind-auth");
      channel.current.onmessage = refresh;
    }
    window.addEventListener("focus", refreshOnFocus);
    const cancelPending = () => { ++version.current; };
    return () => {
      cancelPending();
      window.removeEventListener("focus", refreshOnFocus);
      channel.current?.close();
      channel.current = null;
    };
  }, [refresh]);

  useEffect(() => {
    if (!session?.expiresAt) return;
    const delay = Math.min(2_147_483_647, Math.max(0, session.expiresAt - Date.now() + 1000));
    const timer = window.setTimeout(refresh, delay);
    return () => window.clearTimeout(timer);
  }, [session?.expiresAt, refresh]);

  const changeSession = useCallback((next: Session) => {
    ++version.current;
    setSessionError("");
    setSession(next);
    channel.current?.postMessage("changed");
  }, []);
  return { session, changeSession, sessionError: sourceCleanupError || sessionError, refresh };
}
