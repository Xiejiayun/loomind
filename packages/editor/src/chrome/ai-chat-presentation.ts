import type { AiExecutionStep } from "@loomind/ai";
import type { AiChatMessage } from "../ai-runtime.js";

function normalizeCompactText(value: string | undefined): string {
  return (value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Keeps topic-scoped composer placeholders crisp on a single line while preserving
 * short topic titles verbatim (e.g. `Ask AI about "Solide"…`).
 */
export function formatTopicPlaceholder(
  topicTitle: string,
  template: (title: string) => string,
  maxTitleChars = 20,
): string {
  const compact = topicTitle.trim().replace(/\s+/g, " ");
  if (compact.length <= maxTitleChars) {
    return template(compact);
  }
  const truncated = `${compact.slice(0, Math.max(1, maxTitleChars - 1)).trimEnd()}…`;
  const rendered = template(truncated);
  // Avoid awkward double-ellipsis endings like `Ask AI about "Long topic…"…`
  return rendered.replace(/…(["'”」])…$/, "…$1");
}

/**
 * Filters out redundant `step.detail` subtitles that merely echo the step title,
 * the user's own prompt directly above, or an earlier visible step's detail.
 */
export function resolveVisibleStepDetail(
  step: AiExecutionStep,
  requestPrompt: string | undefined,
  seenDetails: Set<string>,
): string | undefined {
  const raw = step.detail?.trim();
  if (!raw) return undefined;

  const normalizedDetail = normalizeCompactText(raw);
  if (!normalizedDetail) return undefined;

  const normalizedTitle = normalizeCompactText(step.title);
  if (normalizedDetail === normalizedTitle) return undefined;

  if (seenDetails.has(normalizedDetail)) return undefined;

  const normalizedPrompt = normalizeCompactText(requestPrompt);
  if (normalizedPrompt) {
    const exactMatch = normalizedDetail === normalizedPrompt;
    const prefixOrSubstringDuplicate =
      step.phase === "search" &&
      normalizedDetail.length >= 12 &&
      (normalizedPrompt.includes(normalizedDetail) || normalizedDetail.includes(normalizedPrompt));
    if (exactMatch || prefixOrSubstringDuplicate) {
      return undefined;
    }
  }

  seenDetails.add(normalizedDetail);
  return raw;
}

/**
 * Determines whether the execution trace card should auto-expand during an active run.
 * Avoids expanding a 1-step running card that would only repeat the header line verbatim.
 */
export function shouldAutoExpandRunTrace(
  displaySteps: readonly AiExecutionStep[],
  hasPlanGoal: boolean,
  isRunning: boolean,
  requestPrompt?: string,
): boolean {
  if (!isRunning) return false;
  if (hasPlanGoal || displaySteps.length > 1) return true;
  if (displaySteps.length === 1) {
    const seen = new Set<string>();
    return Boolean(resolveVisibleStepDetail(displaySteps[0], requestPrompt, seen));
  }
  return false;
}

/**
 * Hides the generic "Waiting for results…" placeholder once live progress steps
 * or intent metadata are already visible on the pending assistant message.
 */
export function shouldShowPendingPlaceholder(
  msg: Pick<AiChatMessage, "pending" | "content" | "intentSpec">,
  pendingLabel: string,
  hasTrace: boolean,
): boolean {
  if (!msg.pending) return false;
  if (msg.content !== pendingLabel) return false;
  return !hasTrace && !msg.intentSpec;
}

/**
 * Detects when an applied mutation summary repeats the exact assistant message text
 * already rendered directly above it (including localized "Canvas updated · " prefixes).
 */
export function isRedundantMutationSummary(
  messageContent: string | undefined,
  mutationSummary: string | undefined,
): boolean {
  const msgNorm = normalizeCompactText(messageContent);
  const sumNorm = normalizeCompactText(mutationSummary);
  if (!msgNorm || !sumNorm) return false;
  if (msgNorm === sumNorm) return true;
  const stripped = sumNorm.replace(/^(?:canvas updated|画布已更新|畫布已更新)\s*[·:\-–—]\s*/i, "");
  return stripped.length > 0 && stripped === msgNorm;
}

/**
 * Detects when a user message's `@context` tag duplicates the prompt body itself
 * (common on initial map creation when the root topic title equals the user's prompt).
 */
export function isRedundantUserContextLabel(
  content: string | undefined,
  contextLabel: string | undefined,
): boolean {
  const contentNorm = normalizeCompactText(content);
  const labelNorm = normalizeCompactText(contextLabel);
  if (!labelNorm) return true;
  return contentNorm === labelNorm;
}
