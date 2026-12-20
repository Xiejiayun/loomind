import { useEffect, useRef, useState } from "react";
import { isChineseLocale, type Locale } from "@mindmap/core";
import type { DecisionPilotConfig, DecisionPilotJournal } from "./pilot-journal.js";

export interface PilotJournalPanelProps {
  journal: DecisionPilotJournal;
  locale?: Locale;
  className?: string;
  externalError?: string;
}

/** Local, explicit consent only. No event payload or downloaded file is cached in React state. */
export function PilotJournalPanel({ journal, locale = "en", className = "", externalError }: PilotJournalPanelProps) {
  const zh = isChineseLocale(locale);
  const [config, setConfig] = useState<DecisionPilotConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef(Symbol());
  const downloadUrl = useRef<string | null>(null);
  const downloadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const failureMessage = zh ? "无法访问或清理本机日志。记录已暂停时请重试清理；若仍失败，请清除此站点数据。" : "Could not access or clear the local journal. Retry deletion if recording is paused; if it still fails, clear this site's data.";

  function revokeDownload() {
    if (downloadTimer.current !== null) { clearTimeout(downloadTimer.current); downloadTimer.current = null; }
    if (downloadUrl.current) { URL.revokeObjectURL(downloadUrl.current); downloadUrl.current = null; }
  }

  useEffect(() => {
    const revision = Symbol();
    operation.current = revision;
    setConfig(null);
    setError("");
    setBusy(true);
    void journal.loadConfig().then((next) => {
      if (operation.current === revision) setConfig(next);
    }, () => {
      if (operation.current === revision) setError(failureMessage);
    }).finally(() => { if (operation.current === revision) setBusy(false); });
    return () => { operation.current = Symbol(); revokeDownload(); };
  }, [journal, failureMessage]);

  async function setEnabled(enabled: boolean) {
    const revision = Symbol();
    operation.current = revision;
    revokeDownload();
    setBusy(true);
    setError("");
    // Hide the previous identity/count immediately when withdrawing consent.
    if (!enabled) setConfig((previous) => previous ? { ...previous, enabled: false, anonymousParticipantId: null, eventCount: 0 } : null);
    try {
      const next = await journal.setEnabled(enabled);
      if (operation.current === revision) setConfig(next);
    } catch {
      if (operation.current === revision) setError(failureMessage);
    } finally { if (operation.current === revision) setBusy(false); }
  }

  async function exportLog() {
    const revision = Symbol();
    operation.current = revision;
    setBusy(true);
    setError("");
    try {
      const data = await journal.export();
      if (operation.current !== revision) return;
      revokeDownload();
      const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
      downloadUrl.current = url;
      const link = document.createElement("a");
      link.href = url;
      link.download = `loomind-decision-pilot-${data.exportedAt.slice(0, 10)}.json`;
      document.body.append(link);
      try {
        link.click();
        // Safari/WebKit needs the URL alive while the download starts.
        downloadTimer.current = setTimeout(revokeDownload, 1_000);
      } finally { link.remove(); }
      const next = await journal.loadConfig();
      if (operation.current === revision) setConfig(next);
    } catch {
      revokeDownload();
      if (operation.current === revision) setError(failureMessage);
    } finally {
      if (operation.current === revision) setBusy(false);
    }
  }

  return <section className={`lm-source-panel lm-pilot-journal ${className}`.trim()} aria-label={zh ? "本机试点日志" : "Local pilot journal"}>
    <div className="lm-source-card-heading"><strong>{zh ? "本机试点日志（自愿开启）" : "Local pilot journal (optional)"}</strong></div>
    <p>{zh ? "默认关闭。开启后仅在此设备记录任务操作，最多保存 30 天、1000 条事件；不记录正文、提示词、文件名、链接或凭据，也不会上传。" : "Off by default. When enabled, task actions stay on this device for up to 30 days and 1,000 events. No text, prompts, filenames, links, or credentials are recorded. Nothing is uploaded."}</p>
    <label>
      <input type="checkbox" checked={config?.enabled ?? false} disabled={busy || config === null}
        onChange={(event) => void setEnabled(event.target.checked)}/>
      {zh ? "在此设备记录试点事件" : "Record pilot events on this device"}
    </label>
    <p>{config === null ? busy
      ? zh ? "正在读取本机日志设置……" : "Reading local journal settings…"
      : zh ? "日志状态未知。可使用删除按钮撤回同意。" : "Recording status is unknown. Use deletion to withdraw consent."
      : config.enabled
      ? zh ? `已启用；上次读取时保留 ${config.eventCount} 条事件。导出会读取最新日志。` : `Enabled; ${config.eventCount} events at last read. Export reads the latest journal.`
      : zh ? "未记录。主动开启后才会保存新事件。" : "Not recording. Only events after you opt in will be saved."}</p>
    <div className="lm-source-card-heading lm-pilot-actions">
      <button type="button" className="lm-text-button" disabled={busy || !config?.enabled} onClick={() => void exportLog()}>{zh ? "导出试点日志" : "Export pilot log"}</button>
      <button type="button" className="lm-text-button lm-source-remove-button" onClick={() => void setEnabled(false)}>{zh ? "关闭并删除试点日志" : "Disable and delete pilot log"}</button>
    </div>
    <details className="lm-source-warning"><summary>{zh ? "统计口径与删除限制" : "Measurement and deletion limits"}</summary>
      <p>{zh ? "这些事件不能证明评审者已实质使用、决策质量、节省时间或产品市场契合度。未开启前的任务未知；供应商费用未知，导出为 null。删除不影响你已下载的文件。" : "Events do not prove substantive reviewer use, decision quality, time saved, or product-market fit. Earlier tasks are unknown; provider cost is unknown and exported as null. Deletion cannot remove files you already downloaded."}</p>
    </details>
    {(error || externalError) && <p className="lm-form-error" role="alert">{error || externalError}</p>}
  </section>;
}
