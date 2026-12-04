import { useEffect, useRef, useState } from "react";
import { Check, Crown, Gauge, X } from "lucide-react";
import { useI18n } from "./i18n.js";

interface EntitlementsData {
  planTier: "free" | "pro" | "team";
  status: string;
  usage: {
    mapCount: number;
    trashedCount: number;
    activeTokenCount: number;
    aiUsedToday: number;
    aiDailyLimit: number;
    mediaBytesUsed: number;
    storageLimitBytes: number;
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function PlanUsageDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { locale } = useI18n();
  const isZh = locale === "zh";
  const dialog = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<EntitlementsData | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) {
      dialog.current?.close();
      return;
    }
    dialog.current?.showModal();
    let active = true;
    setError("");
    void fetch("/api/account/entitlements", { credentials: "same-origin", cache: "no-store" })
      .then(async (res) => {
        const json = await res.json();
        if (!res.ok) throw new Error(typeof json?.error === "string" ? json.error : "Failed to load usage");
        if (active) setData(json as EntitlementsData);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Failed to load usage");
      });
    return () => { active = false; };
  }, [open]);

  const aiPct = data ? Math.min(100, Math.round((data.usage.aiUsedToday / Math.max(1, data.usage.aiDailyLimit)) * 100)) : 0;
  const mediaPct = data ? Math.min(100, Math.round((data.usage.mediaBytesUsed / Math.max(1, data.usage.storageLimitBytes)) * 100)) : 0;

  return (
    <dialog ref={dialog} className="lm-modal" aria-labelledby="lm-plan-title" onClose={onClose} style={{ maxWidth: 620 }}>
      {open && (
        <div className="lm-modal-inner">
          <div className="lm-modal-heading">
            <div>
              <span className="lm-eyebrow">PLAN & USAGE</span>
              <h2 id="lm-plan-title">{isZh ? "账户方案与配额用量" : "Plan & Quota Usage"}</h2>
            </div>
            <button type="button" className="lm-icon-button-sm" aria-label={isZh ? "关闭" : "Close"} onClick={() => dialog.current?.close()}>
              <X size={15} />
            </button>
          </div>
          <p className="lm-modal-description">
            {isZh
              ? "Loomind 核心思维导图编辑、多结构混排与无水印高清矢量导出永久免费开放。"
              : "Core mind mapping, mixed layouts, and watermark-free vector exports are permanently free."}
          </p>

          {error && <p className="lm-form-error" role="alert">{error}</p>}

          {!data && !error ? (
            <p className="lm-muted">{isZh ? "正在读取实时用量…" : "Loading live usage…"}</p>
          ) : data && (
            <div style={{ display: "grid", gap: 14 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "12px 14px", borderRadius: 12, border: "1px solid var(--lm-border-strong)", background: "var(--lm-bg-elevated)" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                  <Crown size={16} />
                  <strong>{isZh ? "当前方案：" : "Current Plan: "}{data.planTier.toUpperCase()}</strong>
                </div>
                <span style={{ fontSize: 11, opacity: 0.75 }}>{data.status}</span>
              </div>

              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--lm-border-subtle)", background: "var(--lm-bg-elevated)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 6 }}>
                    <span><Gauge size={13} style={{ display: "inline", marginRight: 4 }} />{isZh ? "今日 AI 配额" : "Daily AI Quota"}</span>
                    <strong>{data.usage.aiUsedToday} / {data.usage.aiDailyLimit}</strong>
                  </div>
                  <div style={{ height: 6, borderRadius: 99, background: "rgba(148,163,184,0.2)", overflow: "hidden" }}>
                    <div style={{ width: `${aiPct}%`, height: "100%", background: "#10b981" }} />
                  </div>
                </div>
                <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--lm-border-subtle)", background: "var(--lm-bg-elevated)" }}>
                  <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12, marginBottom: 6 }}>
                    <span>{isZh ? "外置媒体空间" : "Media Storage"}</span>
                    <strong>{formatBytes(data.usage.mediaBytesUsed)} / {formatBytes(data.usage.storageLimitBytes)}</strong>
                  </div>
                  <div style={{ height: 6, borderRadius: 99, background: "rgba(148,163,184,0.2)", overflow: "hidden" }}>
                    <div style={{ width: `${mediaPct}%`, height: "100%", background: "#6366f1" }} />
                  </div>
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: 12, fontSize: 12, opacity: 0.85 }}>
                <span>{isZh ? `活跃导图：${data.usage.mapCount}` : `Active maps: ${data.usage.mapCount}`}</span>
                <span>{isZh ? `回收站：${data.usage.trashedCount}` : `Trash: ${data.usage.trashedCount}`}</span>
                <span>{isZh ? `MCP 密钥：${data.usage.activeTokenCount}` : `MCP tokens: ${data.usage.activeTokenCount}`}</span>
              </div>

              <div style={{ padding: 12, borderRadius: 12, border: "1px solid var(--lm-border-subtle)", fontSize: 12 }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>{isZh ? "已启用核心能力" : "Enabled Capabilities"}</div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
                  {[
                    [isZh ? "无水印 PDF / SVG / PNG / PPTX" : "Watermark-free PDF/SVG/PNG/PPTX", data.features.watermarkFreeExports],
                    [isZh ? "画布 Spatial Diff 提案审阅" : "Canvas Spatial Diff review", data.features.spatialDiffReview],
                    [isZh ? "证据溯源与 Red Team 质检" : "Evidence provenance & Red Team", data.features.evidenceProvenance],
                    [isZh ? "MCP Agent 双向桥接" : "MCP Agent bidirectional bridge", data.features.mcpAgentBridge],
                    [isZh ? "跨图全文检索与双链" : "Cross-map FTS5 & backlinks", data.features.crossMapKnowledgeSearch],
                    [isZh ? "导演版 Pitch 2.0 & 文稿编译" : "Director Pitch 2.0 & brief compiler", data.features.directorPitch],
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
