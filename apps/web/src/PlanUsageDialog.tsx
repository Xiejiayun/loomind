import { useEffect, useRef, useState } from "react";
import { Check, Crown, ExternalLink, Gauge, Sparkles, X } from "lucide-react";
import { getIntlLocale } from "@mindmap/core";
import { getLocale } from "@mindmap/core/i18n";
import { captureDbBookmark, dbBookmarkHeaders } from "./db-bookmark.js";
import { useI18n } from "./i18n.js";

interface EntitlementsData {
  planTier: "free" | "pro" | "team";
  status: string;
  billing?: {
    configured: boolean;
    proAvailable: boolean;
    teamAvailable: boolean;
    hasBillingCustomer: boolean;
    currentPeriodEnd: string | null;
  };
  usage: {
    mapCount: number;
    trashedCount: number;
    activeTokenCount: number;
    aiUsedToday: number;
    aiDailyLimit: number;
  };
  features: {
    watermarkFreeExports: boolean;
    spatialDiffReview: boolean;
    evidenceProvenance: boolean;
    mcpAgentBridge: boolean;
    crossMapKnowledgeSearch: boolean;
    directorPitch: boolean;
    publicLinkControls: boolean;
  };
}

export function PlanUsageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { locale, t } = useI18n();
  const p = t.planDialog;
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<EntitlementsData | null>(null);
  const [error, setError] = useState("");
  const [billingBusy, setBillingBusy] = useState<"pro" | "team" | "portal" | null>(null);

  useEffect(() => {
    const node = dialog.current;
    if (!open) {
      if (node?.open) node.close();
      return;
    }
    if (node && !node.open) node.showModal();
    const controller = new AbortController();
    let active = true;
    setError("");
    setBillingBusy(null);
    void fetch("/api/account/entitlements", {
      credentials: "same-origin",
      cache: "no-store",
      headers: { "X-Loomind-Locale": getLocale(), ...dbBookmarkHeaders() },
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
    })
      .then(async (res) => {
        captureDbBookmark(res);
        const json = await res.json();
        if (!res.ok) throw new Error(typeof json?.error === "string" ? json.error : "Failed to load usage");
        if (active) setData(json as EntitlementsData);
      })
      .catch((err) => {
        if (active && !controller.signal.aborted) setError(err instanceof Error ? err.message : "Failed to load usage");
      });
    return () => { active = false; controller.abort(); };
  }, [open]);

  async function startBillingFlow(action: "pro" | "team" | "portal") {
    if (billingBusy) return;
    setBillingBusy(action);
    setError("");
    try {
      const endpoint = action === "portal" ? "/api/billing/portal" : "/api/billing/checkout";
      const returnPath = typeof location !== "undefined" ? `${location.pathname}${location.search}` : "/app";
      const payload = action === "portal" ? { returnPath } : { tier: action, returnPath };
      const res = await fetch(endpoint, {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          "X-Loomind-Locale": getLocale(),
          ...dbBookmarkHeaders(),
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
      captureDbBookmark(res);
      const json = await res.json().catch(() => ({})) as { url?: string; error?: string };
      if (!res.ok || !json.url) {
        throw new Error(json.error || p.billingError);
      }
      location.assign(json.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : p.billingError);
      setBillingBusy(null);
    }
  }

  const aiPct = data ? Math.min(100, Math.round((data.usage.aiUsedToday / Math.max(1, data.usage.aiDailyLimit)) * 100)) : 0;
  const periodEndFormatted = data?.billing?.currentPeriodEnd
    ? new Date(data.billing.currentPeriodEnd).toLocaleDateString(getIntlLocale(locale))
    : null;

  return (
    <dialog ref={dialog} className="lm-modal lm-account-detail" aria-labelledby="lm-plan-title" onClose={onClose} style={{ maxWidth: 620 }}>
      {open && (
        <div className="lm-modal-inner">
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">PLAN & USAGE</span>
              <h2 id="lm-plan-title">{p.title}</h2>
            </div>
            <button type="button" className="lm-icon-button-sm" aria-label={t.common.close} onClick={() => dialog.current?.close()}>
              <X size={15} />
            </button>
          </div>
          <p className="lm-modal-description">
            {p.desc}
          </p>

          {error && <p className="lm-form-error" role="alert">{error}</p>}

          {!data && !error ? (
            <p className="lm-muted">{p.loading}</p>
          ) : data && (
            <div style={{ display: "grid", gap: 14 }}>
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", gap: 10, padding: "12px 14px", borderRadius: 12, border: "1px solid var(--lm-border-strong)", background: "var(--lm-bg-elevated)" }}>
                <div style={{ display: "grid", gap: 2 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <Crown size={16} />
                    <strong>{p.currentPlan}{data.planTier.toUpperCase()}</strong>
                    <span style={{ fontSize: 11, opacity: 0.75 }}>· {data.status}</span>
                  </div>
                  {periodEndFormatted && (
                    <span style={{ fontSize: 11, opacity: 0.7 }}>{p.renewsOn(periodEndFormatted)}</span>
                  )}
                </div>

                <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
                  {data.planTier === "free" && data.billing?.proAvailable && (
                    <button
                      type="button"
                      className="lm-primary-button"
                      disabled={billingBusy !== null}
                      onClick={() => void startBillingFlow("pro")}
                    >
                      <Sparkles size={13} />
                      {billingBusy === "pro" ? p.openingCheckout : p.upgradeProBtn}
                    </button>
                  )}
                  {(data.planTier === "free" || data.planTier === "pro") && data.billing?.teamAvailable && (
                    <button
                      type="button"
                      className={data.planTier === "free" && data.billing?.proAvailable ? "lm-secondary-button" : "lm-primary-button"}
                      disabled={billingBusy !== null}
                      onClick={() => void startBillingFlow("team")}
                    >
                      {billingBusy === "team" ? p.openingCheckout : p.upgradeTeamBtn}
                    </button>
                  )}
                  {data.billing?.hasBillingCustomer && (
                    <button
                      type="button"
                      className="lm-secondary-button"
                      disabled={billingBusy !== null}
                      onClick={() => void startBillingFlow("portal")}
                    >
                      <ExternalLink size={13} />
                      {billingBusy === "portal" ? p.openingPortal : p.manageBillingBtn}
                    </button>
                  )}
                </div>
              </div>

              <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--lm-border-subtle)", background: "var(--lm-bg-elevated)" }}>
                <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 6 }}>
                  <span><Gauge size={13} style={{ display: "inline", marginRight: 4 }} />{p.dailyAiQuota}</span>
                  <strong>{data.usage.aiUsedToday} / {data.usage.aiDailyLimit}</strong>
                </div>
                <div style={{ height: 6, borderRadius: 99, background: "rgba(148,163,184,0.2)", overflow: "hidden" }}>
                  <div style={{ width: `${aiPct}%`, height: "100%", background: "#10b981" }} />
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12, opacity: 0.85 }}>
                <span>{p.activeMaps(data.usage.mapCount)}</span>
                <span>{p.trashCount(data.usage.trashedCount)}</span>
                <span>{p.mcpTokens(data.usage.activeTokenCount)}</span>
              </div>

              <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--lm-border-subtle)", fontSize: 12 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>{p.enabledCapabilities}</div>
                <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(150px, 100%), 1fr))", gap: 6 }}>
                  {[
                    [p.capExports, data.features.watermarkFreeExports],
                    [p.capSpatialDiff, data.features.spatialDiffReview],
                    [p.capEvidence, data.features.evidenceProvenance],
                    [p.capMcp, data.features.mcpAgentBridge],
                    [p.capKnowledge, data.features.crossMapKnowledgeSearch],
                    [p.capPitch, data.features.directorPitch],
                  ].map(([label, enabled]) => (
                    <span key={String(label)} style={{ display: "flex", alignItems: "center", gap: 6, opacity: enabled ? 1 : 0.45 }}>
                      <Check size={13} style={{ color: "#10b981", flexShrink: 0 }} /> {label}
                    </span>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </dialog>
  );
}
