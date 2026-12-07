import {
  extractSourcePassages,
  type AiProposalItem,
  type AiSourcePassageInput,
  type MindmapIntentSpec,
  type OutlineDraft,
  type OutlineDraftBranch,
} from "@loomind/ai";
import type { MindmapTopic } from "@loomind/core";
import type { AiChatMessage } from "../ai-runtime.js";

/**
 * Returns the ID of the ONLY assistant message whose "Undo" button is safe to expose:
 * - It must be the latest assistant message that actually mutated the canvas.
 * - It must not be pending.
 * - No user/manual edit has occurred since that AI mutation was committed (`currentDocVersion === appliedDocVersion`).
 * - The store itself must currently report `canUndo === true`.
 */
export function resolveUndoableAiMessageId(
  messages: readonly AiChatMessage[],
  opts: {
    canUndo: boolean;
    readOnly: boolean;
    currentDocVersion: number;
    latestMutationMessageId: string | null;
    latestMutationDocVersion: number | null;
  },
): string | null {
  if (opts.readOnly || !opts.canUndo) return null;
  if (!opts.latestMutationMessageId || opts.latestMutationDocVersion === null) return null;
  if (opts.currentDocVersion !== opts.latestMutationDocVersion) return null;

  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (msg.role !== "assistant" || msg.pending) continue;
    const mutated = Boolean(msg.mutation || (msg.outcome?.appliedCount ?? 0) > 0);
    if (!mutated) continue;
    return msg.id === opts.latestMutationMessageId ? msg.id : null;
  }
  return null;
}

/**
 * Detects whether a pasted/submitted chat prompt looks like a long multi-paragraph
 * document or raw notes that should be sliced into line-located `sourcePassages`
 * so the backend grounds generation and populates `EvidenceDrawer`.
 */
export function buildChatSourcePassages(
  rawText: string,
  sourceName = "Pasted Notes",
): { prompt: string; sourcePassages?: AiSourcePassageInput[] } {
  const trimmed = rawText.trim();
  if (!trimmed) return { prompt: "" };

  const lineCount = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0).length;
  const shouldSlice = trimmed.length >= 420 || (lineCount >= 6 && trimmed.length >= 240);
  if (!shouldSlice) {
    return { prompt: trimmed };
  }

  const passages = extractSourcePassages(trimmed, {
    sourceName,
    sourceKind: "text",
    maxPassages: 24,
  });
  if (passages.length === 0) {
    return { prompt: trimmed };
  }

  // Use first instruction-like paragraph if short, otherwise summarize head as prompt while passing full passages
  const blankIdx = trimmed.indexOf("\n\n");
  const head =
    blankIdx > 0 && blankIdx <= 240
      ? trimmed.slice(0, blankIdx).trim()
      : trimmed.slice(0, 600).trim();

  return {
    prompt: head,
    sourcePassages: passages,
  };
}

/**
 * Applies a user's edits (checked branch IDs and renamed branch titles) to an
 * `OutlineDraft` before submitting `approvedOutline` back to Wave 2.
 */
export function buildApprovedOutlineDraft(
  draft: OutlineDraft,
  enabledIds: ReadonlySet<string>,
  titleOverrides: Readonly<Record<string, string>>,
): OutlineDraft | null {
  const branches: OutlineDraftBranch[] = [];
  for (const branch of draft.branches) {
    if (!enabledIds.has(branch.id)) continue;
    const nextTitle = (titleOverrides[branch.id] ?? branch.title).trim();
    if (!nextTitle) continue;
    branches.push({
      ...branch,
      title: nextTitle.slice(0, 120),
    });
  }
  if (branches.length < 2) return null;
  return {
    ...draft,
    branches,
  };
}

/**
 * Determines whether a chat/node-edit request on an existing content-rich map
 * should automatically route through the Spatial Diff safety net when the user
 * hasn't explicitly disabled review mode.
 */
export function shouldAutoEnableSpatialDiff(opts: {
  intent: string;
  explicitReviewMode: boolean | null;
  topicCount: number;
  hasProposalHandler: boolean;
}): boolean {
  if (!opts.hasProposalHandler) return false;
  if (opts.intent === "generate_map") return false;
  if (opts.explicitReviewMode !== null) return opts.explicitReviewMode;
  // Auto-protect existing non-trivial maps (>= 6 nodes) on multi-branch edits/chats
  return opts.topicCount >= 6 && (opts.intent === "chat" || opts.intent === "critique" || opts.intent === "cluster");
}

/**
 * Filters a pending `addChildren` proposal to only the user-checked child indices,
 * returning an updated `AiProposalItem` ready for `applyAiProposalItem`.
 */
export function filterProposalSelectedChildren(
  proposal: AiProposalItem,
  selectedIndices: ReadonlySet<number> | undefined,
): AiProposalItem | null {
  if (proposal.kind !== "add" || proposal.op.kind !== "addChildren" || !selectedIndices) {
    return proposal;
  }
  const filteredItems = proposal.op.items.filter((_, idx) => selectedIndices.has(idx));
  if (filteredItems.length === 0) return null;
  const filteredPreview = proposal.previewItems?.filter((_, idx) => selectedIndices.has(idx));
  return {
    ...proposal,
    previewItems: filteredPreview,
    op: {
      ...proposal.op,
      items: filteredItems,
    },
  };
}

/**
 * Counts all topics under a root topic (for partial-generation stop summaries and safety guards).
 */
export function countTopicSubtree(root: MindmapTopic): number {
  let count = 0;
  const stack: MindmapTopic[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    count += 1;
    for (const child of cur.children) stack.push(child);
  }
  return count;
}

/**
 * Builds a concise follow-up prompt when the user clicks an alternative on a visible
 * Tier A assumption capsule.
 */
export function buildAssumptionPivotPrompt(
  spec: MindmapIntentSpec,
  assumptionLabel: string,
  alternative: string,
  locale: "zh" | "en",
): string {
  if (locale === "en") {
    return `Refine "${spec.topic}" using ${assumptionLabel}: ${alternative}. Keep the core topic focused and restructure accordingly.`;
  }
  return `围绕「${spec.topic}」，将「${assumptionLabel}」调整为「${alternative}」并据此重构导图。`;
}
