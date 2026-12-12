import type { Locale, SyncAdapter } from "@loomind/core";
import {
  applyPreparedAiProposalsBatch, prepareAiProposalsBatch,
  type AiProposalItem, type ApplyAiProposalsReport,
} from "@loomind/ai";

export interface AiProposalRecoveryRecord {
  version: 1;
  id: string;
  createdAt: string;
  snapshots: ApplyAiProposalsReport["recoverySnapshots"];
}

/** Optional for SDK hosts. The Web host requires durable storage before every acceptance. */
export interface AiProposalRecoveryPersistence {
  load(): Promise<AiProposalRecoveryRecord[]>;
  save(record: AiProposalRecoveryRecord): Promise<void>;
  remove(id: string): Promise<void>;
}

export async function acceptAiProposalsWithRecovery(
  adapter: SyncAdapter,
  items: AiProposalItem[],
  persistence?: AiProposalRecoveryPersistence,
  options?: { locale?: Locale; isActive?: () => boolean },
): Promise<{ report: ApplyAiProposalsReport; record?: AiProposalRecoveryRecord }> {
  const prepared = prepareAiProposalsBatch(adapter.getDocument(), items, undefined, options?.locale);
  const record: AiProposalRecoveryRecord | undefined = prepared.recoverySnapshots.length ? {
    version: 1, id: crypto.randomUUID(), createdAt: new Date().toISOString(),
    snapshots: structuredClone(prepared.recoverySnapshots),
  } : undefined;
  // Persist a separate copy: host mutation must not change the commands or recovery shown in the UI.
  if (record && persistence) await persistence.save(structuredClone(record));
  if (options?.isActive && !options.isActive()) throw new Error("PROPOSAL_RECOVERY_CANCELLED");
  const report = applyPreparedAiProposalsBatch(adapter, prepared);
  return { report, record: persistence || report.recoveryRequired ? record : undefined };
}
