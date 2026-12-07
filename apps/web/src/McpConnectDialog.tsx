import { useEffect, useRef, useState, type FormEvent } from "react";
import { Check, Copy, KeyRound, Plus, Terminal, Trash2, X } from "lucide-react";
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
  const { locale } = useI18n();
  const isZh = locale === "zh";
  const dialog = useRef<HTMLDialogElement>(null);
  const [tokens, setTokens] = useState<ApiTokenItem[]>([]);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"maps:write" | "maps:read">("maps:write");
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

  const mcpSnippet = JSON.stringify(
    {
      mcpServers: {
        loomind: {
          command: "node",
          args: ["scripts/loomind-mcp.mjs"],
          env: {
            LOOMIND_API_URL: typeof location !== "undefined" ? location.origin : "https://loomind.jeremyxie.com",
            LOOMIND_API_TOKEN: createdToken ?? "<YOUR_LOOMIND_API_TOKEN>",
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
      setCopyError(isZh ? "无法访问剪贴板，请手动选中并复制。" : "Clipboard unavailable. Please select and copy manually.");
    }
  }

  return (
    <dialog ref={dialog} className="lm-modal" aria-labelledby="lm-mcp-title" onClose={onClose} style={{ maxWidth: 580 }}>
      {open && (
        <div className="lm-modal-inner">
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">MCP / AGENT BRIDGE</span>
              <h2 id="lm-mcp-title">{isZh ? "连接外部 AI Agent (MCP)" : "Connect AI Agents via MCP"}</h2>
            </div>
            <button type="button" className="lm-icon-button-sm" aria-label={isZh ? "关闭" : "Close"} onClick={() => dialog.current?.close()}>
              <X size={15} />
            </button>
          </div>
          <p className="lm-modal-description">
            {isZh
              ? "生成个人 API 密钥，让 Claude Code、GitHub Copilot 或 Cursor 直接创建、增量编辑 Loomind 导图并读取你的人类评审意见。"
              : "Generate a personal API token so Claude Code, GitHub Copilot, or Cursor can create, incrementally edit, and read human reviews on your Loomind maps."}
          </p>

          {error && <p className="lm-form-error" role="alert">{error}</p>}
          {copyError && <p className="lm-form-error" role="status">{copyError}</p>}

          <form onSubmit={(e) => void createToken(e)} style={{ display: "flex", gap: 8, marginBottom: 12 }}>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength={64}
              placeholder={isZh ? "密钥名称（如 Claude Code）" : "Token name (e.g. Claude Code)"}
              style={{ flex: 1 }}
            />
            <select value={scope} onChange={(e) => setScope(e.target.value as "maps:write" | "maps:read")} aria-label="Scope">
              <option value="maps:write">{isZh ? "读写 (maps:write)" : "Read & Write"}</option>
              <option value="maps:read">{isZh ? "只读 (maps:read)" : "Read-only"}</option>
            </select>
            <button type="submit" className="lm-primary-button" disabled={busy || !name.trim()}>
              <Plus size={14} /> {isZh ? "生成" : "Create"}
            </button>
          </form>

          {createdToken && (
            <div style={{ padding: 12, borderRadius: 10, border: "1px solid rgba(16,185,129,0.4)", background: "rgba(16,185,129,0.08)", marginBottom: 12 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                <span><KeyRound size={13} style={{ display: "inline", marginRight: 4 }} />{isZh ? "新密钥仅显示一次，请立即复制保存：" : "New token (shown once):"}</span>
                <button type="button" className="lm-secondary-button" onClick={() => void copy(createdToken, "token")}>
                  {copiedKey === "token" ? <Check size={13} /> : <Copy size={13} />} {copiedKey === "token" ? (isZh ? "已复制" : "Copied") : (isZh ? "复制" : "Copy")}
                </button>
              </div>
              <code style={{ display: "block", wordBreak: "break-all", fontSize: 11 }}>{createdToken}</code>
            </div>
          )}

          <div style={{ marginBottom: 14 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              <span><Terminal size={13} style={{ display: "inline", marginRight: 4 }} />{isZh ? "MCP 客户端配置（Claude Code / Cursor / Copilot）" : "MCP Client Config (Claude Code / Cursor / Copilot)"}</span>
              <button type="button" className="lm-secondary-button" onClick={() => void copy(mcpSnippet, "config")}>
                {copiedKey === "config" ? <Check size={13} /> : <Copy size={13} />} {copiedKey === "config" ? (isZh ? "已复制" : "Copied") : (isZh ? "复制 JSON" : "Copy JSON")}
              </button>
            </div>
            <pre style={{ margin: 0, padding: 10, borderRadius: 10, background: "var(--lm-bg-elevated)", border: "1px solid var(--lm-border-subtle)", fontSize: 11, overflowX: "auto" }}>{mcpSnippet}</pre>
          </div>

          <div>
            <h3 style={{ fontSize: 12, marginBottom: 6 }}>{isZh ? `有效密钥 (${tokens.length})` : `Active Tokens (${tokens.length})`}</h3>
            {loading ? (
              <p className="lm-muted">{isZh ? "加载中…" : "Loading…"}</p>
            ) : tokens.length === 0 ? (
              <p className="lm-muted">{isZh ? "尚未创建个人 API 密钥。" : "No API tokens yet."}</p>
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
                          {isZh ? "确认撤销" : "Confirm revoke"}
                        </button>
                        <button type="button" className="lm-secondary-button" style={{ height: 26, padding: "0 10px", fontSize: 11 }} disabled={busy} onClick={() => setConfirmRevokeId(null)}>
                          {isZh ? "取消" : "Cancel"}
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="lm-icon-button-sm" disabled={busy} aria-label={isZh ? "撤销" : "Revoke"} onClick={() => setConfirmRevokeId(tok.id)}>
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
