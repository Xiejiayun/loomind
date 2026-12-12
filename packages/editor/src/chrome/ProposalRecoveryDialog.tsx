import type { AiProposalRecoveryRecord } from "../proposal-recovery.js";
import { downloadBlob } from "../canvas/export-raster.js";
import { useEditorI18n } from "../i18n.js";
import { FileDialog } from "./FileDialog.js";

export function ProposalRecoveryDialog({ records, error, busy, loading, isDark, onRemove, onReload, onClose }: {
  records: AiProposalRecoveryRecord[]; error: string | null; busy: boolean; loading: boolean; isDark: boolean;
  onRemove: (id: string) => void; onReload: () => void; onClose: () => void;
}) {
  const { t } = useEditorI18n();
  const text = t.proposalRecovery;
  const button = "rounded-lg border border-[var(--lm-border-strong)] px-3 py-2 text-xs disabled:opacity-40";
  return <FileDialog title={text.title} description={text.description} isDark={isDark} onClose={onClose}>
    {error && <p role="alert" className="mb-3 text-xs text-amber-600 dark:text-amber-300">{error}</p>}
    <button type="button" className={button} onClick={onReload} disabled={loading || busy}>{text.retry}</button>
    {loading ? <p role="status" className="mt-3 text-xs">{text.loading}</p> : records.length === 0
      ? <p className="mt-3 text-xs">{text.empty}</p>
      : <ul className="mt-3 space-y-3">{records.map((record) => <li key={record.id} className="rounded-lg border border-[var(--lm-border-strong)] p-3">
        <p className="break-all text-xs"><time dateTime={record.createdAt}>{record.createdAt}</time> · {record.id.slice(0, 8)}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={button} onClick={() => downloadBlob(new Blob([JSON.stringify(record, null, 2)], { type: "application/json" }), `loomind-proposal-recovery-${record.id}.json`)}>{text.download}</button>
          <button type="button" className={button} disabled={busy} onClick={() => onRemove(record.id)}>{text.remove}</button>
        </div>
      </li>)}</ul>}
  </FileDialog>;
}
