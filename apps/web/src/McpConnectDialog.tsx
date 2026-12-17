import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, Globe, KeyRound, Plus, Terminal, Trash2, X } from "lucide-react";
import { getLocale } from "@mindmap/core/i18n";
import { captureDbBookmark, dbBookmarkHeaders } from "./db-bookmark.js";
import { useI18n } from "./i18n.js";

interface ApiTokenItem {
  id: string;
  name: string;
  prefix: string;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export function McpConnectDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useI18n();
  const m = t.mcpDialog;
  const dialog = useRef<HTMLDialogElement>(null);
  const [tokens, setTokens] = useState<ApiTokenItem[]>([]);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"maps:write" | "maps:read">("maps:write");
  const [transportTab, setTransportTab] = useState<"http" | "stdio">("http");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<"token" | "config" | null>(null);
  const [copyError, setCopyError] = useState("");
  const [confirmRevokeId, setConfirmRevokeId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const node = dialog.current;
    if (!open) {
      if (node?.open) node.close();
      return;
    }
    if (node && !node.open) node.showModal();
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError("");
    setCopyError("");
    setConfirmRevokeId(null);
    setCreatedToken(null);
    void fetch("/api/tokens", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
    })
      .then(async (res) => {
        captureDbBookmark(res);
        const data = await res.json();
        if (!res.ok) throw new Error(typeof data?.error === "string" ? data.error : "Failed to load tokens");
        if (active && Array.isArray(data)) setTokens(data as ApiTokenItem[]);
      })
      .catch((err) => {
        if (active && !controller.signal.aborted) setError(err instanceof Error ? err.message : "Failed to load tokens");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; controller.abort(); };
  }, [open]);

  async function createToken(event: FormEvent) {
    event.preventDefault();
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/tokens", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json", "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
        body: JSON.stringify({ name: clean, scope }),
        signal: AbortSignal.timeout(12_000),
      });
      captureDbBookmark(res);
      const data = await res.json() as ApiTokenItem & { token?: string; error?: string };
      if (!res.ok) throw new Error(data.error || "Failed to create token");
      setTokens((prev) => [{ id: data.id, name: data.name, prefix: data.prefix, scope: data.scope, createdAt: data.createdAt, lastUsedAt: null }, ...prev]);
      setCreatedToken(data.token ?? null);
      setName("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create token");
    } finally {
      setBusy(false);
    }
  }

  async function revokeToken(id: string) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await fetch(`/api/tokens/${encodeURIComponent(id)}`, {
        method: "DELETE",
        credentials: "same-origin",
        headers: { "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
        signal: AbortSignal.timeout(12_000),
      });
      captureDbBookmark(res);
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(data.error || "Failed to revoke token");
      }
      setTokens((prev) => prev.filter((item) => item.id !== id));
      setConfirmRevokeId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to revoke token");
    } finally {
      setBusy(false);
    }
  }

  const origin = typeof location !== "undefined" ? location.origin : "https://loomind.jeremyxie.com";
  const tokenPlaceholder = createdToken ?? "<YOUR_LOOMIND_API_TOKEN>";

  const mcpSnippet = transportTab === "http"
    ? JSON.stringify(
        {
          mcpServers: {
            loomind: {
              type: "http",
              url: `${origin}/api/mcp`,
              headers: {
                Authorization: `Bearer ${tokenPlaceholder}`,
              },
            },
          },
        },
        null,
        2,
      )
    : JSON.stringify(
        {
          mcpServers: {
            loomind: {
              command: "node",
              args: ["scripts/loomind-mcp.mjs"],
              env: {
                LOOMIND_API_URL: origin,
                LOOMIND_API_TOKEN: tokenPlaceholder,
              },
            },
          },
        },
        null,
        2,
      );

  async function copy(text: string, which: "token" | "config") {
    try {
      await navigator.clipboard.writeText(text);
      setCopyError("");
      setCopiedKey(which);
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      setCopyError(m.clipboardError);
    }
  }

  return (
    <dialog ref={dialog} className="lm-modal lm-account-detail" aria-labelledby="lm-mcp-title" onClose={onClose} style={{ maxWidth: 580 }}>
      {open && (
        <div className="lm-modal-inner">
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">MCP / AGENT BRIDGE</span>
              <h2 id="lm-mcp-title">{m.title}</h2>
            </div>
            <button type="button" className="lm-icon-button-sm" aria-label={t.common.close} onClick={() => dialog.current?.close()}>
              <X size={15} />
            </button>
          </div>
          <p className="lm-modal-description">
            {m.desc}
          </p>

          {error && <p className="lm-form-error" role="alert">{error}</p>}
          {copyError && <p className="lm-form-error" role="status">{copyError}</p>}

          <form className="lm-mcp-form" onSubmit={(event) => void createToken(event)}>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              placeholder={m.namePlaceholder}
              aria-label={m.namePlaceholder}
            />
            <select value={scope} onChange={(e) => setScope(e.target.value as "maps:write" | "maps:read")} aria-label="Scope">
              <option value="maps:write">{m.scopeWrite}</option>
              <option value="maps:read">{m.scopeRead}</option>
            </select>
            <button type="submit" className="lm-primary-button" disabled={busy || !name.trim()}>
              <Plus size={14} /> {m.createBtn}
            </button>
          </form>

          {createdToken && (
            <div style={{ padding: 12, borderRadius: 10, border: "1px solid rgba(16,185,129,0.4)", background: "rgba(16,185,129,0.08)", marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                <span><KeyRound size={13} style={{ display: "inline", marginRight: 4 }} />{m.newTokenNotice}</span>
                <button type="button" className="lm-secondary-button" onClick={() => void copy(createdToken, "token")}>
                  {copiedKey === "token" ? <Check size={13} /> : <Copy size={13} />} {copiedKey === "token" ? m.copied : m.copy}
                </button>
              </div>
              <code style={{ display: "block", wordBreak: "break-all", fontSize: 11 }}>{createdToken}</code>
            </div>
          )}

          <div style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12, fontWeight: 600, marginBottom: 8 }}>
              <div className="lm-outline-mode-switch" role="tablist" aria-label={m.configHeading}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={transportTab === "http"}
                  className={transportTab === "http" ? "is-active" : ""}
                  onClick={() => setTransportTab("http")}
                >
                  <Globe size={11} aria-hidden="true" />
                  {m.httpTab}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={transportTab === "stdio"}
                  className={transportTab === "stdio" ? "is-active" : ""}
                  onClick={() => setTransportTab("stdio")}
                >
                  <Terminal size={11} aria-hidden="true" />
                  {m.stdioTab}
                </button>
              </div>
              <button type="button" className="lm-secondary-button" onClick={() => void copy(mcpSnippet, "config")}>
                {copiedKey === "config" ? <Check size={13} /> : <Copy size={13} />} {copiedKey === "config" ? m.copied : m.copyJson}
              </button>
            </div>
            <pre style={{ margin: 0, padding: 10, borderRadius: 10, background: "var(--lm-bg-elevated)", border: "1px solid var(--lm-border-subtle)", fontSize: 11, overflowX: "auto" }}>{mcpSnippet}</pre>
          </div>

          <div>
            <h3 style={{ fontSize: 12, marginBottom: 6 }}>{m.activeTokens(tokens.length)}</h3>
            {loading ? (
              <p className="lm-muted">{m.loading}</p>
            ) : tokens.length === 0 ? (
              <p className="lm-muted">{m.empty}</p>
            ) : (
              <ul style={{ listStyle: "none", padding: 0, margin: 0, display: "grid", gap: 6 }}>
                {tokens.map((tok) => (
                  <li key={tok.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "8px 10px", borderRadius: 8, border: "1px solid var(--lm-border-subtle)", fontSize: 12 }}>
                    <div>
                      <strong>{tok.name}</strong> <code style={{ opacity: 0.7 }}>{tok.prefix}…</code> · <span style={{ opacity: 0.75 }}>{tok.scope}</span>
                    </div>
                    {confirmRevokeId === tok.id ? (
                      <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                        <button type="button" className="lm-danger-button" style={{ height: 26, padding: "0 10px", fontSize: 11 }} disabled={busy} onClick={() => void revokeToken(tok.id)}>
                          {m.confirmRevoke}
                        </button>
                        <button type="button" className="lm-secondary-button" style={{ height: 26, padding: "0 10px", fontSize: 11 }} disabled={busy} onClick={() => setConfirmRevokeId(null)}>
                          {t.common.cancel}
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="lm-icon-button-sm" disabled={busy} aria-label={m.revoke} onClick={() => setConfirmRevokeId(tok.id)}>
                        <Trash2 size={13} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </dialog>
  );
}
