import {
  extractSourcePassages,
  inferPromptLanguage,
  resolveContentLocale,
  type AiChatHistoryTurn,
  type AiProposalItem,
  type AiSourcePassageInput,
  type AiSteerInput,
  type IntentGoalArchetype,
  type IntentGranularity,
  type MindmapIntentSpec,
  type NodeAiActionKind,
  type OutlineDraft,
  type OutlineDraftBranch,
} from "@loomind/ai";
import { isChineseLocale, type Locale, type MindmapStructure, type MindmapTopic } from "@loomind/core";
import type { AiChatMessage } from "../ai-runtime.js";

const RETRYABLE_EXPLICIT_ACTIONS = new Set<string>([
  "generate_map",
  "expand",
  "deepDive",
  "diverge",
  "tasks",
  "summarize",
  "elaborateNote",
  "cluster",
  "restyle",
  "critique",
]);

/**
 * Builds clean multi-turn conversation history for AI follow-up turns:
 * - Excludes pending, error, and stopped assistant turns so failure notices don't pollute context.
 * - Retains up to 10 recent turns with 800-char content budget.
 * - Appends compact accepted/rejected Spatial Diff review outcomes so follow-up turns know what the user kept.
 */
export function buildMultiTurnChatHistory(
  messages: readonly AiChatMessage[],
  liveProposals?: readonly AiProposalItem[],
): AiChatHistoryTurn[] {
  const statusById = liveProposals?.length
    ? new Map(liveProposals.map((p) => [p.id, p.status]))
    : null;

  return messages
    .filter((m) => {
      if (m.pending || !m.content.trim()) return false;
      if (m.role === "assistant" && (m.status === "error" || m.status === "stopped")) return false;
      return true;
    })
    .slice(-10)
    .map((m) => {
      let proposalSummary = "";
      if (m.role === "assistant" && m.proposals && m.proposals.length > 0) {
        let accepted = 0;
        let rejected = 0;
        let pending = 0;
        for (const prop of m.proposals) {
          const st = statusById?.get(prop.id) ?? prop.status;
          if (st === "accepted") accepted += 1;
          else if (st === "rejected") rejected += 1;
          else pending += 1;
        }
        const parts: string[] = [];
        if (accepted > 0) parts.push(`accepted=${accepted}`);
        if (rejected > 0) parts.push(`rejected=${rejected}`);
        if (pending > 0) parts.push(`pending=${pending}`);
        if (parts.length > 0) proposalSummary = `proposals(${parts.join(",")})`;
      }
      const baseResult = (m.outcome?.summary ?? m.mutation?.summary)?.slice(0, 200);
      const resultSummary = [baseResult, proposalSummary].filter(Boolean).join(" | ").slice(0, 260);
      return {
        role: m.role,
        ...(m.sourceTaskId ? { sourceTaskId: m.sourceTaskId } : {}),
        content: (m.contextLabel ? `@${m.contextLabel}: ${m.content}` : m.content).slice(0, 800),
        ...(m.plan?.goal ? { planSummary: m.plan.goal.slice(0, 200) } : {}),
        ...(resultSummary ? { resultSummary } : {}),
        ...(m.outcome?.highlights?.length ? { topicIds: m.outcome.highlights.slice(0, 6).map((topic) => topic.topicId) } : {}),
      };
    });
}

/**
 * Resolves the explicit action to preserve when retrying a failed AI message.
 * Keeps `generate_map` and all node quick actions (`expand`, `tasks`, `critique`,
 * `restyle`, etc.) intact instead of downgrading them to free-form `chat`.
 */
export function resolveRetryExplicitAction(
  requestAction: string | undefined,
): NodeAiActionKind | "generate_map" | undefined {
  if (!requestAction || requestAction === "chat") return undefined;
  return RETRYABLE_EXPLICIT_ACTIONS.has(requestAction)
    ? (requestAction as NodeAiActionKind | "generate_map")
    : undefined;
}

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

const VALID_ASSUMPTION_STRUCTURES = new Set<MindmapStructure>([
  "mindmap",
  "logic",
  "org",
  "brace",
  "indented",
  "timeline",
  "fishbone",
  "treeTable",
  "matrix",
]);

function mapAlternativeToArchetype(alternative: string): IntentGoalArchetype | undefined {
  const raw = alternative.trim();
  if (
    raw === "decision_compare" ||
    raw === "execution_plan" ||
    raw === "root_cause" ||
    raw === "system_breakdown" ||
    raw === "knowledge_study" ||
    raw === "brainstorm_strategy" ||
    raw === "meeting_sop" ||
    raw === "org_hierarchy" ||
    raw === "source_synthesis"
  ) {
    return raw;
  }
  if (/路线图|执行计划|actionable\s+roadmap|execution\s+roadmap|plan/i.test(raw)) return "execution_plan";
  if (/对比|决策|compare|comparison|trade-?offs?/i.test(raw)) return "decision_compare";
  if (/根因|痛点|复盘|diagnose|root[- ]?cause/i.test(raw)) return "root_cause";
  if (/知识|框架|学习|knowledge|overview|study/i.test(raw)) return "knowledge_study";
  if (/架构|系统|system|architecture/i.test(raw)) return "system_breakdown";
  if (/头脑风暴|发散|策略|brainstorm|strategy|ideation/i.test(raw)) return "brainstorm_strategy";
  if (/会议|sop|meeting|procedure/i.test(raw)) return "meeting_sop";
  if (/组织|分工|org|organization/i.test(raw)) return "org_hierarchy";
  if (/原文|资料|source\s+synthesis/i.test(raw)) return "source_synthesis";
  return undefined;
}

function mapAlternativeToGranularity(alternative: string): IntentGranularity | undefined {
  const raw = alternative.trim();
  if (raw === "executive" || raw === "standard" || raw === "deep_actionable") return raw;
  if (/高管|速览|executive|brief|concise/i.test(raw)) return "executive";
  if (/深度|落地|可执行|deep|actionable/i.test(raw)) return "deep_actionable";
  if (/标准|balanced|standard/i.test(raw)) return "standard";
  return undefined;
}

/**
 * Translates a clicked Tier A assumption alternative into structured `AiSteerInput`
 * so the backend updates `confirmedIntentSpec` (structure, archetype, granularity)
 * rather than leaving the old assumption in place.
 */
export function buildAssumptionPivotSteer(
  assumptionKey: string,
  alternative: string,
): AiSteerInput | undefined {
  const clean = alternative.trim();
  if (!clean) return undefined;
  if (assumptionKey === "structure" && VALID_ASSUMPTION_STRUCTURES.has(clean as MindmapStructure)) {
    return { structure: clean as MindmapStructure, action: "generate_map" };
  }
  if (assumptionKey === "goalArchetype") {
    const goalArchetype = mapAlternativeToArchetype(clean);
    if (goalArchetype) return { goalArchetype, action: "generate_map" };
  }
  if (assumptionKey === "granularity") {
    const granularity = mapAlternativeToGranularity(clean);
    if (granularity) return { granularity, action: "generate_map" };
  }
  return undefined;
}

/**
 * Builds a concise follow-up prompt when the user clicks an alternative on a visible
 * Tier A assumption capsule. Always follows the map's content language (derived from
 * `spec.constraints.language`, `spec.topic`, or `fallbackText`) rather than UI `locale`
 * so switching layout/scenario/depth in an English UI never flips a Chinese map into English.
 */
export function buildAssumptionPivotPrompt(
  spec: MindmapIntentSpec,
  assumptionLabel: string,
  alternative: string,
  locale: Locale,
  fallbackText?: string,
): string {
  const inferredFallbackLang = fallbackText ? inferPromptLanguage(fallbackText) : undefined;
  const effectiveLang =
    spec.constraints?.language ??
    inferPromptLanguage(spec.topic) ??
    inferredFallbackLang;
  const contentLocale = resolveContentLocale(
    {
      topic: spec.topic,
      constraints: effectiveLang ? { ...spec.constraints, language: effectiveLang } : spec.constraints,
    },
    locale,
  );
  const isContentEn = !isChineseLocale(contentLocale);
  const langInstruction =
    effectiveLang && !/^(?:chinese|english|zh|en)$/i.test(effectiveLang)
      ? isContentEn
        ? ` Keep all generated content in ${effectiveLang}.`
        : ` 请保持全部生成内容使用 ${effectiveLang}。`
      : "";

  if (isContentEn) {
    return `Refine "${spec.topic}" using ${assumptionLabel}: ${alternative}. Keep the core topic focused and restructure accordingly.${langInstruction}`;
  }
  return `围绕「${spec.topic}」，将「${assumptionLabel}」调整为「${alternative}」并据此重构导图。${langInstruction}`;
}

/**
 * Resolves the `sourcePassages` to carry forward when rebuilding a request from a
 * follow-up UI card (outline confirmation, clarification answers, assumption pivot,
 * retry, or continue) where `requestPrompt` alone may be a short instruction.
 */
export function resolveReusableSourcePassages(
  msg: AiChatMessage | undefined,
  messages: readonly AiChatMessage[],
  fallbackPassages?: readonly AiSourcePassageInput[],
): AiSourcePassageInput[] | undefined {
  if (msg?.requestSourcePassages && msg.requestSourcePassages.length > 0) {
    return msg.requestSourcePassages.slice(0, 24);
  }
  for (let i = messages.length - 1; i >= 0; i--) {
    const candidate = messages[i]?.requestSourcePassages;
    if (candidate && candidate.length > 0) {
      return candidate.slice(0, 24);
    }
  }
  if (fallbackPassages && fallbackPassages.length > 0) {
    return fallbackPassages.slice(0, 24);
  }
  return undefined;
}

export interface MapPitchSourceContext {
  sourcePassages?: AiSourcePassageInput[];
  researchContextNotes?: string;
}

/**
 * Collects user-supplied `sourcePassages` and persisted web-search research briefs /
 * source descriptions from the map's AI conversation history so Pitch Studio
 * automatically inherits grounding materials across outline, synthesis, and slide ops.
 */
export function collectMapPitchContext(
  messages: readonly AiChatMessage[],
  initialSourcePassages?: readonly AiSourcePassageInput[],
  maxNotesChars = 2400,
): MapPitchSourceContext {
  const passages: AiSourcePassageInput[] = [];
  const seenPassageKeys = new Set<string>();
  const passageIds = new Set<string>();
  let nextId = 1;
  const addPassage = (p: AiSourcePassageInput) => {
    if (passages.length >= 24) return;
    const quote = p.quote?.trim();
    if (!quote) return;
    const key = JSON.stringify([p.sourceKind, p.sourceName, p.url, p.locator, quote]);
    if (seenPassageKeys.has(key)) return;
    seenPassageKeys.add(key);
    let id = p.id;
    while (passageIds.has(id)) id = `pitch-${nextId++}`;
    passageIds.add(id);
    passages.push({ ...p, id, quote });
  };

  for (let i = messages.length - 1; i >= 0; i--) {
    for (const p of messages[i]?.requestSourcePassages ?? []) {
      addPassage(p);
    }
  }
  for (const p of initialSourcePassages ?? []) {
    addPassage(p);
  }

  const noteLines: string[] = [];
  const seenBriefs = new Set<string>();
  const seenSourceUrls = new Set<string>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const steps = messages[i]?.steps ?? [];
    for (const step of steps) {
      if (step.researchBrief?.trim()) {
        const brief = step.researchBrief.trim();
        const key = brief.slice(0, 120);
        if (!seenBriefs.has(key)) {
          seenBriefs.add(key);
          noteLines.push(`[Research Brief]\n${brief.slice(0, 1200)}`);
        }
      }
      for (const src of step.sources ?? []) {
        if (!src.description?.trim()) continue;
        const urlKey = src.url.trim().toLowerCase();
        if (seenSourceUrls.has(urlKey)) continue;
        seenSourceUrls.add(urlKey);
        const kindTag = src.descriptionKind === "context_excerpt" ? " [model summary]" : "";
        noteLines.push(`- ${src.title} (${src.url})${kindTag}: ${src.description.trim().slice(0, 260)}`);
        if (seenSourceUrls.size >= 8) break;
      }
    }
  }

  const joinedNotes = noteLines.join("\n").trim();
  const researchContextNotes = joinedNotes
    ? joinedNotes.length > maxNotesChars
      ? `${joinedNotes.slice(0, maxNotesChars - 3)}...`
      : joinedNotes
    : undefined;

  return {
    ...(passages.length > 0 ? { sourcePassages: passages } : {}),
    ...(researchContextNotes ? { researchContextNotes } : {}),
  };
}
