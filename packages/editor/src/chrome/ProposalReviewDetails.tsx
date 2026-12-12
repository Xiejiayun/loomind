import React from "react";
import type { AiProposalItem } from "@loomind/ai";
import { useEditorI18n } from "../i18n.js";

/** Shared by the canvas and chat review: expose replaced evidence, not just its count. */
export const ProposalReviewDetails: React.FC<{
  proposal: AiProposalItem;
  floating?: boolean;
}> = ({ proposal, floating = false }) => {
  const { t } = useEditorI18n();
  const blocked = proposal.status === "stale" || proposal.status === "conflict";
  const changes = proposal.citationChanges;
  const hasChanges = Boolean(changes && (changes.added.length || changes.removed.length));
  return (
    <div className="relative mt-1 text-[11px]" data-proposal-review-status={proposal.status}>
      {blocked && <p role="status" className="my-1 font-medium">
        {proposal.status === "stale" ? t.spatialDiff.staleBadge : t.spatialDiff.conflictBadge}
        {" · "}{proposal.reviewReason === "apply_failed" || proposal.reviewReason === "changed_after_apply"
          ? t.spatialDiff.recoveryNotice : t.spatialDiff.changedNotice}
      </p>}
      {hasChanges && <details onPointerDown={(event) => event.stopPropagation()} onClick={(event) => event.stopPropagation()}>
        <summary className="cursor-pointer font-medium" aria-label={t.spatialDiff.reviewEvidence}>
          {t.spatialDiff.reviewEvidence}{" "}
          <span aria-label={t.spatialDiff.addedCitations}>+{changes!.added.length}</span>{" / "}
          <span aria-label={t.spatialDiff.removedCitations}>−{changes!.removed.length}</span>
        </summary>
        <div className={floating
          ? "absolute left-0 top-full z-50 mt-1 max-h-64 w-72 overflow-auto rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] p-2 text-[var(--lm-text-primary)] shadow-lg"
          : "mt-1 max-h-64 overflow-auto"}>
          {(["removed", "added"] as const).map((kind) => changes![kind].length > 0 && <div key={kind}>
            <p className="mt-1 font-semibold">{kind === "added" ? t.spatialDiff.addedCitations : t.spatialDiff.removedCitations}</p>
            <ul className="space-y-1">
              {changes![kind].map((citation, index) => <li key={`${citation.id}-${index}`} className="break-words rounded border border-current/15 p-1.5">
                <span>{kind === "added" ? "+" : "−"} {citation.sourceName}{citation.locator ? ` · ${citation.locator}` : ""}</span>
                {citation.quote && <blockquote className="mt-0.5 whitespace-pre-wrap opacity-90">{citation.quote}</blockquote>}
              </li>)}
            </ul>
          </div>)}
        </div>
      </details>}
    </div>
  );
};
