import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import * as Popover from "@radix-ui/react-popover";
import {
  AlertCircle,
  ArrowUp,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Crosshair,
  ExternalLink,
  FileText,
  GitCompare,
  Globe,
  Image as ImageIcon,
  ImagePlus,
  ListChecks,
  Loader2,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Users,
  X,
} from "lucide-react";
import {
  collectAllTopics,
  findTopicLocation,
  isChineseLocale,
  richTextToPlainText,
  type MindmapLayoutResult,
} from "@loomind/core";
import {
  AiClientError,
  buildExternalImageAttachment,
  executeRemoteAiStream,
  type AiExecutionStep,
  type AiProposalItem,
  type AiSearchImage,
  type AiSourcePassageInput,
  type AiSourceTaskInput,
  type AiSourceTaskContinuation,
  type AiSteerInput,
  type AiStreamEvent,
  type MindmapIntentSpec,
  type NodeAiActionKind,
  type OutlineDraft,
  type PivotSuggestion,
  type UserIntentHints,
} from "@loomind/ai";
import type { AiChatMessage, AiChatPersistence, AiSourceTaskSession, EditorAiRuntime, InitialAiPayload } from "../ai-runtime.js";
import { emitCompletedDecisionGeneration, emitDecisionTaskEvent, type DecisionTaskEventSink } from "../decision-task-events.js";
import { ProposalReviewDetails } from "./ProposalReviewDetails.js";
import { useMindmapStore, useMindmapStoreApi } from "../context.js";
import { useEditorI18n } from "../i18n.js";
import {
  buildChatSourcePassages,
  buildMultiTurnChatHistory,
  countTopicSubtree,
  resolveRetryExplicitAction,
  resolveReusableSourcePassages,
  resolveUndoableAiMessageId,
  shouldAutoEnableSpatialDiff,
} from "./ai-intent-helpers.js";
import {
  ClarifyIntentCard,
  IntentSpecCapsule,
  OutlineDraftCard,
  PivotSuggestionsBar,
} from "./AiIntentWidgets.js";
import { collectSearchImages, collectSearchSources, filterVisibleExecutionSteps } from "./ai-search-sources.js";
import {
  formatTopicPlaceholder,
  isRedundantMutationSummary,
  isRedundantUserContextLabel,
  resolveVisibleStepDetail,
  shouldAutoExpandRunTrace,
  shouldShowPendingPlaceholder,
} from "./ai-chat-presentation.js";
import { persistAiImages, prepareAiImage, type AiImagePersistenceResult } from "./ai-image-persistence.js";
import { EditorConfirmDialog } from "./EditorConfirmDialog.js";
import { isImeComposingEvent } from "./input-guards.js";
import { createAiMessageBuffer } from "./ai-message-buffer.js";

export type { AiChatMessage };

export type QueuedAiRequest =
  | {
      type: "prompt";
      prompt: string;
      payload?: InitialAiPayload;
      explicitAction?: NodeAiActionKind | "generate_map";
      topicId?: string;
    }
  | { type: "focus"; topicId?: string };

interface ExecutePromptExtras {
  sourceTask?: AiSourceTaskInput;
  sourceTaskId?: string;
  sourceTaskContinuation?: AiSourceTaskContinuation;
  userIntentHints?: UserIntentHints;
  sourcePassages?: AiSourcePassageInput[];
  confirmedIntentSpec?: MindmapIntentSpec;
  clarificationAnswers?: Record<string, string>;
  approvedOutline?: OutlineDraft;
  steer?: AiSteerInput;
  skipClarify?: boolean;
  displayText?: string;
  forceTargetTopicId?: string;
}

export interface AiChatPanelProps {
  onDecisionTaskEvent?: DecisionTaskEventSink;
  open: boolean;
  openerRef?: React.RefObject<Element | null>;
  isDark: boolean;
  layout: MindmapLayoutResult;
  seedTitle?: string;
  queuedRequest?: QueuedAiRequest;
  aiRuntime?: EditorAiRuntime;
  chatPersistence?: AiChatPersistence;
  sourceSession?: AiSourceTaskSession | null;
  sourceLoading?: boolean;
  sourceError?: boolean;
  sourceTaskRestoreRequired?: boolean;
  onSourceSessionChange?: (session: AiSourceTaskSession) => void;
  onConfigureSources?: () => void;
  readOnly?: boolean;
  embedded?: boolean;
  mobileSheetHeight?: "half" | "full";
  onToggleMobileSheetHeight?: () => void;
  onAiStreamingChange?: (streaming: { active: boolean; mode: "full" | "branch" | null }) => void;
  onFocusTopic?: (topicId: string) => void;
  onConsumeQueuedRequest?: () => void;
  onMessagesChange?: (messages: AiChatMessage[]) => void;
  pendingProposals?: AiProposalItem[];
  onAddProposals?: (items: AiProposalItem[]) => void;
  onAcceptProposal?: (proposalId: string) => void;
  onRejectProposal?: (proposalId: string) => void;
  onClose: () => void;
}

function upsertStepList(list: AiExecutionStep[] | undefined, next: AiExecutionStep): AiExecutionStep[] {
  const current = list ?? [];
  const idx = current.findIndex((s) => s.id === next.id);
  if (idx === -1) return [...current, next];
  const copy = current.slice();
  copy[idx] = next;
  return copy;
}

export const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 64;

export function isNearChatScrollBottom(
  metrics: { scrollTop: number; scrollHeight: number; clientHeight: number },
  thresholdPx = AUTO_SCROLL_BOTTOM_THRESHOLD_PX,
): boolean {
  return metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight <= thresholdPx;
}

interface ChatMessageRowProps {
  msg: AiChatMessage;
  isLatestAssistant: boolean;
  canShowUndo: boolean;
  canUndoPartial: boolean;
  showPivots: boolean;
  isExpandedRun: boolean;
  isDark: boolean;
  busy: boolean;
  readOnly: boolean;
  imageInsertPending: boolean;
  insertedImageUrl: string | null;
  imageInsertError: string | null;
  insertTargetTopicTitle: string;
  brokenImageUrls: Record<string, true>;
  pendingProposals?: AiProposalItem[];
  webSearchRequired: boolean;
  hasSourceSession: boolean;
  onUpgradeToPro?: () => void;
  hasTopic: (topicId: string) => boolean;
  onToggleExpandedRun: (msgId: string, nextExpanded: boolean) => void;
  onFocusTopic: (topicId: string) => void;
  onPreviewImage: (img: AiSearchImage) => void;
  onMarkImageBroken: (url: string) => void;
  onAttachSearchImage: (img: AiSearchImage) => void;
  onRetryImagePersistence: (msg: AiChatMessage) => void;
  onAcceptProposal?: (proposalId: string) => void;
  onRejectProposal?: (proposalId: string) => void;
  onPivotAssumption: (msg: AiChatMessage, prompt: string, steer?: AiSteerInput, displayText?: string) => void;
  onSubmitClarify: (msg: AiChatMessage, answers: Record<string, string>, displaySummary?: string) => void;
  onSkipClarify: (msg: AiChatMessage) => void;
  onConfirmOutline: (msg: AiChatMessage, approved: OutlineDraft) => void;
  onRetryMessage: (msg: AiChatMessage) => void;
  onEditMessagePrompt: (msg: AiChatMessage) => void;
  onRetryWithoutSearch: (msg: AiChatMessage) => void;
  onContinueStopped: (msg: AiChatMessage) => void;
  onUndoMutation: () => void;
  onSelectPivot: (suggestion: PivotSuggestion, spec: MindmapIntentSpec | undefined, msg: AiChatMessage) => void;
  onDismissPivots: (msgId: string) => void;
}

const ChatMessageRow: React.FC<ChatMessageRowProps> = React.memo(({
  msg,
  isLatestAssistant,
  canShowUndo,
  canUndoPartial,
  showPivots,
  isExpandedRun,
  isDark,
  busy,
  readOnly,
  imageInsertPending,
  insertedImageUrl,
  imageInsertError,
  insertTargetTopicTitle,
  brokenImageUrls,
  pendingProposals,
  webSearchRequired,
  hasSourceSession,
  onUpgradeToPro,
  hasTopic,
  onToggleExpandedRun,
  onFocusTopic,
  onPreviewImage,
  onMarkImageBroken,
  onAttachSearchImage,
  onRetryImagePersistence,
  onAcceptProposal,
  onRejectProposal,
  onPivotAssumption,
  onSubmitClarify,
  onSkipClarify,
  onConfirmOutline,
  onRetryMessage,
  onEditMessagePrompt,
  onRetryWithoutSearch,
  onContinueStopped,
  onUndoMutation,
  onSelectPivot,
  onDismissPivots,
}) => {
  const { t } = useEditorI18n();
  const [showAllImages, setShowAllImages] = useState(false);
  const [showAllSources, setShowAllSources] = useState(false);
  const borderCls = "border-[var(--lm-border-subtle)]";
  const mutedTextCls = "text-[var(--lm-text-secondary)]";

  const rawSearchImages = useMemo(() => collectSearchImages(msg.steps), [msg.steps]);
  const visibleSearchImages = useMemo(
    () => rawSearchImages.filter((img) => !brokenImageUrls[img.imageUrl]),
    [rawSearchImages, brokenImageUrls],
  );
  const searchSources = useMemo(() => collectSearchSources(msg.steps), [msg.steps]);
  const imagePersistence = useMemo(
    () => msg.steps?.find((step) => step.id === "media-persist"),
    [msg.steps],
  );
  const hasImageInsertError = Boolean(
    imageInsertError && rawSearchImages.some((image) => image.imageUrl === imageInsertError),
  );

  if (msg.role === "user") {
    const showUserContext = !isRedundantUserContextLabel(msg.content, msg.contextLabel);
    return (
      <div className="flex flex-col items-end">
        <div className="max-w-[88%] rounded-2xl rounded-br-sm border border-[var(--lm-iris-border)]/75 bg-[var(--lm-iris-soft)] px-3 py-2 text-[12.5px] leading-[1.55] text-[var(--lm-text-primary)]">
          {showUserContext && msg.contextLabel && (
            <div className={`mb-1 max-w-full truncate text-[10.5px] font-medium ${mutedTextCls}`}>
              @ {msg.contextLabel}
            </div>
          )}
          <div className="whitespace-pre-wrap break-words">{msg.content}</div>
        </div>
      </div>
    );
  }

  const steps = msg.steps ?? [];
  const hasTrace = Boolean(msg.plan?.goal || steps.length > 0);
  const displaySteps = hasTrace ? filterVisibleExecutionSteps(steps) : [];
  const isRunning = Boolean(msg.pending || msg.status === "running");
  const doneSteps = displaySteps.filter((s) => s.status === "done").length;
  const added = msg.outcome?.stats.addedNodes ?? 0;
  const updated = msg.outcome?.stats.updatedNodes ?? 0;
  const durationMs = msg.outcome?.stats.durationMs;
  const activeStep = displaySteps.find((s) => s.status === "running");
  const visibleStepRows = (() => {
    const seen = new Set<string>();
    return displaySteps.map((step) => ({
      step,
      visibleDetail: resolveVisibleStepDetail(step, msg.requestPrompt, seen),
    }));
  })();
  const hasPlanGoal = Boolean(msg.plan?.goal);
  const canExpandTrace = Boolean(
    hasPlanGoal ||
      visibleStepRows.length > 1 ||
      (visibleStepRows.length === 1 && (!isRunning || Boolean(visibleStepRows[0].visibleDetail))),
  );
  const showExpandedTrace = canExpandTrace && isExpandedRun;
  const summaryLabel = isRunning
    ? (showExpandedTrace && visibleStepRows.length > 1
        ? t.aiChat.runningSummary(doneSteps, visibleStepRows.length)
        : (activeStep?.title || t.aiChat.runningSummary(doneSteps, visibleStepRows.length)))
    : msg.status === "stopped"
      ? t.aiChat.stoppedSummary(doneSteps)
      : msg.status === "error"
        ? t.aiChat.errorSummary(doneSteps)
        : t.aiChat.doneSummary(displaySteps.length || (msg.plan?.steps.length ?? 0), added, updated, durationMs);
  const insertLabel = t.aiChat.searchImageInsertToNode(insertTargetTopicTitle);
  const showPendingLoader = shouldShowPendingPlaceholder(msg, t.aiChat.pending, hasTrace);
  const showContentBody = Boolean(msg.content && !(msg.pending && msg.content === t.aiChat.pending));
  const displayedImages = showAllImages ? visibleSearchImages : visibleSearchImages.slice(0, 4);
  const hiddenImageCount = Math.max(0, visibleSearchImages.length - displayedImages.length);
  const displayedSources = showAllSources ? searchSources : searchSources.slice(0, 3);
  const hiddenSourceCount = Math.max(0, searchSources.length - displayedSources.length);
  const mutationSummary = msg.mutation?.summary || msg.outcome?.summary;
  const hideDuplicateMutationSummary = isRedundantMutationSummary(msg.content, mutationSummary);
  const visibleHighlights = msg.outcome?.highlights.filter((h) => hasTopic(h.topicId)).slice(0, 4) ?? [];
  const canLocateMutation = Boolean(msg.mutation?.targetTopicId && hasTopic(msg.mutation.targetTopicId));
  const hasDistinctLayoutStat = Boolean(
    msg.outcome?.stats.layoutChanged &&
      !(msg.intentSpec && !msg.clarification && !msg.outlineDraft && msg.intentSpec.recommendedStructure === msg.outcome.stats.layoutChanged),
  );
  const hasMutationFooterContent = Boolean(
    (!hideDuplicateMutationSummary && mutationSummary) ||
      visibleHighlights.length > 0 ||
      canLocateMutation ||
      canShowUndo ||
      hasDistinctLayoutStat ||
      (!hasTrace && ((msg.outcome?.stats.addedNodes ?? 0) > 0 || (msg.outcome?.stats.updatedNodes ?? 0) > 0)),
  );

  return (
    <div className="flex flex-col items-start">
      <div className="w-full space-y-2">
        <div className={`flex items-center gap-1.5 text-[11px] font-medium ${mutedTextCls}`}>
          <Sparkles className="h-3 w-3 text-[var(--lm-iris)]/80" />
          <span>Loomind</span>
        </div>

        {hasTrace && (
          <div
            className={`rounded-lg border text-[11.5px] ${
              isDark
                ? "border-white/[0.07] bg-white/[0.025]"
                : "border-slate-900/[0.07] bg-white/75"
            }`}
          >
            {canExpandTrace ? (
              <button
                type="button"
                onClick={() => onToggleExpandedRun(msg.id, !isExpandedRun)}
                aria-expanded={showExpandedTrace}
                className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                  isDark ? "hover:bg-white/[0.04]" : "hover:bg-slate-900/[0.03]"
                }`}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  {isRunning ? (
                    <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-500" />
                  ) : msg.status === "error" || msg.status === "stopped" ? (
                    <AlertCircle className="h-3 w-3 shrink-0 text-amber-500" />
                  ) : (
                    <ListChecks className="h-3 w-3 shrink-0 text-[var(--lm-status-ok)]" />
                  )}
                  <span className="truncate font-medium text-[var(--lm-text-primary)]">{summaryLabel}</span>
                </span>
                {showExpandedTrace ? (
                  <ChevronDown className={`h-3.5 w-3.5 shrink-0 ${mutedTextCls}`} />
                ) : (
                  <ChevronRight className={`h-3.5 w-3.5 shrink-0 ${mutedTextCls}`} />
                )}
              </button>
            ) : (
              <div className="flex items-center gap-1.5 px-2.5 py-1.5">
                {isRunning ? (
                  <Loader2 className="h-3 w-3 shrink-0 animate-spin text-sky-500" />
                ) : msg.status === "error" || msg.status === "stopped" ? (
                  <AlertCircle className="h-3 w-3 shrink-0 text-amber-500" />
                ) : (
                  <ListChecks className="h-3 w-3 shrink-0 text-[var(--lm-status-ok)]" />
                )}
                <span className="truncate font-medium text-[var(--lm-text-primary)]">{summaryLabel}</span>
              </div>
            )}

            {showExpandedTrace && (
              <div className={`space-y-2 border-t px-2.5 py-2 ${borderCls}`}>
                {hasPlanGoal && (
                  <div className="space-y-0.5">
                    <div className={`text-[10px] font-semibold uppercase tracking-wide ${mutedTextCls}`}>
                      {t.aiChat.planHeading}
                    </div>
                    <p className="text-[11px] font-medium leading-snug text-[var(--lm-text-primary)]">
                      {msg.plan!.goal}
                    </p>
                  </div>
                )}

                {visibleStepRows.length > 0 && (
                  <div className="space-y-1">
                    {hasPlanGoal && (
                      <div className={`text-[10px] font-semibold uppercase tracking-wide ${mutedTextCls}`}>
                        {t.aiChat.stepsHeading}
                      </div>
                    )}
                    <ul className="space-y-1">
                      {visibleStepRows.map(({ step, visibleDetail }) => {
                        const canFocus = Boolean(step.topicId && hasTopic(step.topicId));
                        return (
                          <li key={step.id} className="flex items-start justify-between gap-2 text-[11px]">
                            <div className="flex min-w-0 items-start gap-1.5">
                              <span className="mt-0.5 shrink-0">
                                {step.status === "running" ? (
                                  <Loader2 className="h-3 w-3 animate-spin text-sky-500" />
                                ) : step.status === "error" ? (
                                  <AlertCircle className="h-3 w-3 text-amber-500" />
                                ) : (
                                  <CheckCircle2 className="h-3 w-3 text-[var(--lm-status-ok)]" />
                                )}
                              </span>
                              <div className="min-w-0">
                                <span className="leading-snug text-[var(--lm-text-primary)]">{step.title}</span>
                                {visibleDetail && (
                                  <div className={`truncate text-[10px] leading-snug ${mutedTextCls}`}>
                                    {visibleDetail}
                                  </div>
                                )}
                              </div>
                            </div>
                            {canFocus && (
                              <button
                                type="button"
                                onClick={() => onFocusTopic(step.topicId!)}
                                title={t.aiChat.locateNode}
                                aria-label={t.aiChat.locateNode}
                                className={`mt-0.5 shrink-0 rounded p-0.5 transition ${
                                  isDark ? "text-[#9ca3b0] hover:bg-white/[0.08] hover:text-white" : "text-[#525b6b] hover:bg-slate-200/70"
                                }`}
                              >
                                <Crosshair className="h-3 w-3" />
                              </button>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Tier A: Visible Intent & Assumptions Capsule */}
        {msg.intentSpec && !msg.clarification && !msg.outlineDraft && (
          <IntentSpecCapsule
            spec={msg.intentSpec}
            isDark={isDark}
            disabled={busy || readOnly}
            sourceLanguageHint={msg.requestPrompt || msg.content}
            onPivotAssumption={
              !readOnly
                ? (prompt, steer, displayText) => onPivotAssumption(msg, prompt, steer, displayText)
                : undefined
            }
          />
        )}

        {showPendingLoader && (
          <div className={`inline-flex items-center gap-1.5 text-[12px] ${mutedTextCls}`}>
            <Loader2 className="h-3 w-3 animate-spin text-[var(--lm-iris)]" />
            <span>{t.aiChat.pending}</span>
          </div>
        )}

        {showContentBody && (
          <div className="whitespace-pre-wrap break-words text-[12.5px] leading-[1.6] text-[var(--lm-text-primary)]">
            {msg.content}
          </div>
        )}

        {/* Tier B: 1–2 Step Quick Clarify Card */}
        {!readOnly && !msg.pending && isLatestAssistant && msg.clarification && (
          <ClarifyIntentCard
            data={msg.clarification}
            isDark={isDark}
            disabled={busy}
            onSubmitAnswers={(answers, displaySummary) => onSubmitClarify(msg, answers, displaySummary)}
            onSkipDefault={() => onSkipClarify(msg)}
          />
        )}

        {/* Tier C: Editable Outline Draft Card */}
        {!readOnly && !msg.pending && isLatestAssistant && msg.outlineDraft && (
          <OutlineDraftCard
            data={msg.outlineDraft}
            isDark={isDark}
            disabled={busy}
            onConfirmOutline={(approved) => onConfirmOutline(msg, approved)}
          />
        )}

        {imagePersistence && (
          <div className="space-y-1 text-[11px]" role="status">
            <p>{imagePersistence.title}</p>
            {imagePersistence.status === "error" && !readOnly && (
              <button type="button" disabled={busy} className="underline" onClick={() => onRetryImagePersistence(msg)}>
                {t.aiChat.imageSaveRetry}
              </button>
            )}
          </div>
        )}
        {hasImageInsertError && (
          <p role="alert" className="text-[11px] text-amber-600">{t.aiChat.imageSaveFailure}</p>
        )}

        {visibleSearchImages.length > 0 && (
          <div
            aria-label={t.aiChat.searchImagesHeading(visibleSearchImages.length)}
            className={`rounded-xl border p-2 text-[11.5px] ${
              isDark
                ? "border-white/[0.07] bg-white/[0.02]"
                : "border-slate-900/[0.07] bg-white/75"
            }`}
          >
            <div className={`mb-1.5 flex items-center justify-between gap-1.5 text-[10.5px] font-semibold ${mutedTextCls}`}>
              <span className="inline-flex items-center gap-1.5">
                <ImageIcon className="h-3 w-3 shrink-0" />
                <span>{t.aiChat.searchImagesHeading(visibleSearchImages.length)}</span>
              </span>
              {visibleSearchImages.length > 4 && (
                <button
                  type="button"
                  onClick={() => setShowAllImages((v) => !v)}
                  className="text-[10.5px] font-medium text-[var(--lm-iris)] hover:underline"
                >
                  {showAllImages ? t.aiChat.showLess : t.aiChat.showMore(hiddenImageCount)}
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {displayedImages.map((img) => {
                const caption = img.title || img.domain || "";
                const isInserted = insertedImageUrl === img.imageUrl;
                return (
                  <div
                    key={img.imageUrl}
                    className={`group relative overflow-hidden rounded-lg border transition ${
                      isDark
                        ? "border-white/[0.08] bg-white/[0.03] hover:border-white/[0.2]"
                        : "border-slate-900/[0.08] bg-white hover:border-slate-900/[0.2]"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => onPreviewImage(img)}
                      aria-label={caption ? `${t.aiChat.searchImagePreviewAria}: ${caption}` : t.aiChat.searchImagePreviewAria}
                      className="block w-full text-left"
                    >
                      <div className={`aspect-[16/10] w-full overflow-hidden ${isDark ? "bg-black/35" : "bg-slate-100"}`}>
                        <img
                          src={img.imageUrl}
                          alt={caption}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-full w-full object-cover transition duration-200 group-hover:scale-[1.03]"
                          onError={() => onMarkImageBroken(img.imageUrl)}
                        />
                      </div>
                      <div className="px-2 py-1">
                        {img.title && (
                          <div className="truncate text-[10.5px] font-medium leading-snug text-[var(--lm-text-primary)]">
                            {img.title}
                          </div>
                        )}
                        {img.domain && (
                          <div className={`truncate text-[10px] ${mutedTextCls}`}>{img.domain}</div>
                        )}
                      </div>
                    </button>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onAttachSearchImage(img);
                        }}
                        disabled={busy || imageInsertPending}
                        title={isInserted ? t.aiChat.searchImageInserted : insertLabel}
                        aria-label={isInserted ? t.aiChat.searchImageInserted : insertLabel}
                        className={`absolute right-1.5 top-1.5 inline-flex h-6 w-6 items-center justify-center rounded-md border backdrop-blur-md transition ${
                          isInserted
                            ? "border-emerald-400/50 bg-emerald-600/90 text-white"
                            : "border-white/20 bg-black/55 text-white opacity-90 hover:bg-black/75 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
                        }`}
                      >
                        {isInserted ? <Check className="h-3.5 w-3.5" /> : <ImagePlus className="h-3.5 w-3.5" />}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {searchSources.length > 0 && (
          <div
            aria-label={t.aiChat.referencesHeading(searchSources.length)}
            className={`rounded-xl border p-2 text-[11.5px] ${
              isDark
                ? "border-white/[0.07] bg-white/[0.02]"
                : "border-slate-900/[0.07] bg-white/75"
            }`}
          >
            <div className={`mb-1.5 flex items-center justify-between gap-1.5 text-[10.5px] font-semibold ${mutedTextCls}`}>
              <span className="inline-flex items-center gap-1.5">
                <Globe className="h-3 w-3 shrink-0" />
                <span>{t.aiChat.referencesHeading(searchSources.length)}</span>
              </span>
              {searchSources.length > 3 && (
                <button
                  type="button"
                  onClick={() => setShowAllSources((v) => !v)}
                  className="text-[10.5px] font-medium text-[var(--lm-iris)] hover:underline"
                >
                  {showAllSources ? t.aiChat.showLess : t.aiChat.showMore(hiddenSourceCount)}
                </button>
              )}
            </div>
            <ol className="space-y-1">
              {displayedSources.map((source, idx) => {
                const isOfficial = source.sourceType === "official";
                const isDocs = source.sourceType === "docs";
                const badgeLabel = isOfficial
                  ? t.aiChat.sourceTypeLabels.official
                  : isDocs
                    ? t.aiChat.sourceTypeLabels.docs
                    : null;
                const badgeCls = isOfficial
                  ? isDark
                    ? "bg-emerald-500/20 text-emerald-300 border border-emerald-400/25"
                    : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                  : isDark
                    ? "bg-sky-500/20 text-sky-300 border border-sky-400/25"
                    : "bg-sky-50 text-sky-700 border border-sky-200";
                return (
                  <li key={source.url}>
                    <a
                      href={source.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={source.url}
                      className={`group flex items-start gap-2 rounded-lg border px-2 py-1.5 transition ${
                        isDark
                          ? "border-white/[0.06] bg-white/[0.02] hover:border-white/[0.16] hover:bg-white/[0.06]"
                          : "border-slate-900/[0.06] bg-white/90 hover:border-slate-900/[0.16] hover:bg-white"
                      }`}
                    >
                      <span
                        className={`mt-0.5 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ${
                          isDark ? "bg-white/[0.08] text-[#c4cad4]" : "bg-slate-200/80 text-[#3c4454]"
                        }`}
                      >
                        {idx + 1}
                      </span>
                      {source.imageUrl && !brokenImageUrls[source.imageUrl] && (
                        <img
                          src={source.imageUrl}
                          alt=""
                          loading="lazy"
                          referrerPolicy="no-referrer"
                          className="h-8 w-11 shrink-0 rounded object-cover border border-black/10 dark:border-white/10"
                          onError={() => onMarkImageBroken(source.imageUrl!)}
                        />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                          <span className="truncate font-medium leading-snug text-[var(--lm-text-primary)] group-hover:underline underline-offset-2">
                            {source.title}
                          </span>
                          {badgeLabel && (
                            <span className={`shrink-0 rounded px-1.5 py-px text-[9.5px] font-semibold ${badgeCls}`}>
                              {badgeLabel}
                            </span>
                          )}
                        </span>
                        <span className={`block truncate text-[10px] ${mutedTextCls}`}>{source.domain}</span>
                      </span>
                      <ExternalLink className={`mt-0.5 h-3 w-3 shrink-0 opacity-45 transition group-hover:opacity-90 ${mutedTextCls}`} />
                    </a>
                  </li>
                );
              })}
            </ol>
          </div>
        )}

        {/* Spatial Diff Proposal List inside Chat */}
        {msg.proposals && msg.proposals.length > 0 && !msg.pending && (
          <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-2.5 text-[11.5px]">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-emerald-600 dark:text-emerald-300">
              <GitCompare className="h-3.5 w-3.5 shrink-0" />
              <span>{t.aiChat.proposalsHeading(msg.proposals.length)}</span>
            </div>
            <ul className="space-y-1.5">
              {msg.proposals.map((prop) => {
                const live = pendingProposals?.find((p) => p.id === prop.id);
                const status = live?.status ?? prop.status;
                return (
                  <li
                    key={prop.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/90 px-2 py-1.5"
                  >
                    <button
                      type="button"
                      onClick={() => onFocusTopic(prop.targetTopicId)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="truncate font-medium">{prop.title}</div>
                      {(prop.detail || prop.afterText) && (
                        <div className={`truncate text-[10.5px] ${mutedTextCls}`}>
                          {prop.detail || prop.afterText}
                        </div>
                      )}
                    </button>
                    <div className="order-last w-full"><ProposalReviewDetails proposal={live ?? prop} /></div>
                    {status === "pending" && !readOnly ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => onAcceptProposal?.(prop.id)}
                          aria-label={t.spatialDiff.acceptOne}
                          className="inline-flex items-center gap-0.5 rounded-md bg-emerald-600 px-2 py-0.5 text-[10.5px] font-semibold text-white transition hover:bg-emerald-500"
                        >
                          <Check className="h-3 w-3" /> {t.spatialDiff.accept}
                        </button>
                        <button
                          type="button"
                          onClick={() => onRejectProposal?.(prop.id)}
                          aria-label={t.spatialDiff.rejectOne}
                          className="inline-flex items-center rounded-md border border-[var(--lm-border-subtle)] px-1.5 py-0.5 text-[10.5px] text-[var(--lm-text-secondary)] transition hover:bg-red-500/15 hover:text-red-500"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ) : (
                      <span className={`shrink-0 text-[10.5px] font-medium ${status === "accepted" ? "text-emerald-500" : mutedTextCls}`}>
                        {status === "accepted" ? t.spatialDiff.acceptedBadge : status === "stale" ? t.spatialDiff.staleBadge : status === "conflict" ? t.spatialDiff.conflictBadge : t.spatialDiff.rejectedBadge}
                      </span>
                    )}
                    {(status === "stale" || status === "conflict") && !readOnly && (
                      <button type="button" onClick={() => onRejectProposal?.(prop.id)} className="text-[10.5px] underline">{t.spatialDiff.rejectOne}</button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {/* Error Recovery Action Bar */}
        {!readOnly && msg.status === "error" && !msg.pending && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5" data-ai-error-actions="true">
            {msg.upgradePrompt && onUpgradeToPro && (
              <button
                type="button"
                onClick={onUpgradeToPro}
                className="inline-flex items-center gap-1.5 rounded-full bg-[var(--lm-button)] px-3 py-1 text-[11px] font-medium text-[var(--lm-button-text)] transition hover:bg-[var(--lm-button-hover)]"
              >
                <Sparkles className="h-3 w-3" /> {t.aiChat.upgradeCta}
              </button>
            )}
            {msg.requestPrompt && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onRetryMessage(msg)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-strong)] bg-[var(--lm-bg-elevated)] px-2.5 py-1 text-[11px] font-medium text-[var(--lm-text-primary)] transition hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-iris-soft)] disabled:opacity-45"
                >
                  <RefreshCw className="h-3 w-3" /> {t.aiChat.retryBtn}
                </button>
                <button
                  type="button"
                  onClick={() => onEditMessagePrompt(msg)}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2.5 py-1 text-[11px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                >
                  <Pencil className="h-3 w-3" /> {t.aiChat.editPromptBtn}
                </button>
                {!msg.sourceTaskId && !hasSourceSession && !webSearchRequired &&
                  (msg.errorCode === "UPSTREAM_TIMEOUT" ||
                    msg.errorCode === "UPSTREAM_ERROR" ||
                    msg.errorCode === "NETWORK_ERROR") && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onRetryWithoutSearch(msg)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2.5 py-1 text-[11px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] disabled:opacity-45"
                  >
                    {t.aiChat.retryWithoutSearchBtn}
                  </button>
                )}
              </>
            )}
          </div>
        )}

        {/* Stopped / Aborted Recovery Card */}
        {!readOnly && msg.status === "stopped" && !msg.pending && (
          <div
            data-ai-stopped-actions="true"
            className="rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-2.5 text-[11px]"
          >
            {(msg.partialNodeCount ?? 0) > 0 && (
              <div className={`mb-2 ${mutedTextCls}`}>
                {t.aiChat.stoppedPartialCount(msg.partialNodeCount!)}
              </div>
            )}
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy}
                onClick={() => onContinueStopped(msg)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--lm-button)] px-2.5 py-1 font-medium text-[var(--lm-button-text)] transition hover:bg-[var(--lm-button-hover)] disabled:opacity-45"
              >
                <Play className="h-3 w-3" /> {t.aiChat.continueBtn}
              </button>
              {canUndoPartial && (
                <button
                  type="button"
                  onClick={onUndoMutation}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--lm-border-subtle)] px-2.5 py-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                >
                  <RotateCcw className="h-3 w-3" /> {t.aiChat.undoPartialBtn}
                </button>
              )}
            </div>
          </div>
        )}

        {/* Applied Mutation Summary Card */}
        {(msg.mutation || (msg.outcome?.appliedCount ?? 0) > 0) && !msg.pending && hasMutationFooterContent && (
          <div className="rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/75 px-2.5 py-2 text-[11px]">
            {!hideDuplicateMutationSummary && mutationSummary && (
              <div className="mb-1.5 flex items-center gap-1.5 font-medium text-[var(--lm-text-primary)]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--lm-status-ok)]" />
                <span className="truncate">{mutationSummary}</span>
              </div>
            )}
            {msg.outcome &&
              ((!hasTrace && (msg.outcome.stats.addedNodes > 0 || msg.outcome.stats.updatedNodes > 0)) ||
                hasDistinctLayoutStat) && (
                <div className={`mb-1.5 flex flex-wrap items-center gap-1 text-[10.5px] ${mutedTextCls}`}>
                  {!hasTrace && msg.outcome.stats.addedNodes > 0 && (
                    <span className="rounded bg-[var(--lm-bg-elevated)] px-1.5 py-0.5">
                      {t.aiChat.statsAdded(msg.outcome.stats.addedNodes)}
                    </span>
                  )}
                  {!hasTrace && msg.outcome.stats.updatedNodes > 0 && (
                    <span className="rounded bg-[var(--lm-bg-elevated)] px-1.5 py-0.5">
                      {t.aiChat.statsUpdated(msg.outcome.stats.updatedNodes)}
                    </span>
                  )}
                  {hasDistinctLayoutStat && msg.outcome.stats.layoutChanged && (
                    <span className="rounded bg-[var(--lm-bg-elevated)] px-1.5 py-0.5">
                      {t.aiChat.statsLayout(
                        t.structures[msg.outcome.stats.layoutChanged as keyof typeof t.structures] ??
                          msg.outcome.stats.layoutChanged,
                      )}
                    </span>
                  )}
                </div>
              )}
            {visibleHighlights.length > 0 && (
              <div className="mb-1.5 flex flex-wrap gap-1">
                {visibleHighlights.map((h) => (
                  <button
                    key={h.topicId}
                    type="button"
                    onClick={() => onFocusTopic(h.topicId)}
                    className="max-w-[140px] truncate rounded-md border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-1.5 py-0.5 text-[10.5px] text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-border-strong)] hover:text-[var(--lm-text-primary)]"
                  >
                    {h.title}
                  </button>
                ))}
              </div>
            )}
            {(canLocateMutation || canShowUndo) && (
              <div className="flex items-center gap-1.5">
                {canLocateMutation && (
                  <button
                    type="button"
                    onClick={() => onFocusTopic(msg.mutation!.targetTopicId!)}
                    className="inline-flex items-center gap-1 rounded-md border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2 py-0.5 text-[11px] text-[var(--lm-text-secondary)] transition hover:border-[var(--lm-border-strong)] hover:text-[var(--lm-text-primary)]"
                  >
                    <Crosshair className="h-3 w-3" /> {t.aiChat.locateNode}
                  </button>
                )}
                {canShowUndo && (
                  <button
                    type="button"
                    data-ai-undo-btn={msg.id}
                    onClick={onUndoMutation}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                  >
                    <RotateCcw className="h-3 w-3" /> {t.aiChat.undoChange}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {/* Post-generation Pivot Chips */}
        {showPivots && (
          <PivotSuggestionsBar
            suggestions={msg.pivotSuggestions!}
            disabled={busy}
            onSelectPivot={(suggestion) => onSelectPivot(suggestion, msg.intentSpec, msg)}
            onDismiss={() => onDismissPivots(msg.id)}
          />
        )}
      </div>
    </div>
  );
});
ChatMessageRow.displayName = "ChatMessageRow";

export const AiChatPanel: React.FC<AiChatPanelProps> = React.memo(({
  onDecisionTaskEvent,
  open,
  openerRef,
  isDark,
  layout,
  seedTitle,
  queuedRequest,
  aiRuntime,
  chatPersistence,
  sourceSession,
  sourceLoading = false,
  sourceError = false,
  sourceTaskRestoreRequired = false,
  onSourceSessionChange,
  onConfigureSources,
  readOnly = false,
  embedded = false,
  mobileSheetHeight,
  onToggleMobileSheetHeight,
  onAiStreamingChange,
  onFocusTopic,
  onConsumeQueuedRequest,
  onMessagesChange,
  pendingProposals,
  onAddProposals,
  onAcceptProposal,
  onRejectProposal,
  onClose,
}) => {
  const storeApi = useMindmapStoreApi();
  const doc = useMindmapStore((s) => s.doc);
  const adapter = useMindmapStore((s) => s.adapter);
  const selectedTopicIds = useMindmapStore((s) => s.selectedTopicIds);
  const selectTopics = useMindmapStore((s) => s.selectTopics);
  const setCamera = useMindmapStore((s) => s.setCamera);
  const undo = useMindmapStore((s) => s.undo);
  const canUndo = useMindmapStore((s) => s.canUndo);
  const { locale, t } = useEditorI18n();

  const skipInitialHistoryLoad = Boolean(queuedRequest?.type === "prompt" && queuedRequest.payload?.skipInitialHistoryLoad);
  const skipInitialHistoryLoadRef = useRef(skipInitialHistoryLoad);
  skipInitialHistoryLoadRef.current = skipInitialHistoryLoad;
  const [messages, setMessages] = useState<AiChatMessage[]>(() => chatPersistence?.loadCached?.() ?? []);
  const [historyLoading, setHistoryLoading] = useState(
    Boolean(chatPersistence?.loadRemote) && !skipInitialHistoryLoad,
  );
  const [expandedRuns, setExpandedRuns] = useState<Record<string, boolean>>({});
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const restoringContext = historyLoading || sourceLoading;
  const promptBusy = busy || restoringContext;
  const [sourceRequestError, setSourceRequestError] = useState(false);
  const sourceSessionRef = useRef(sourceSession);
  sourceSessionRef.current = sourceSession;
  useEffect(() => { setSourceRequestError(false); }, [sourceSession?.task.taskId]);
  const [ignoreSelection, setIgnoreSelection] = useState(false);
  const [regenerateConfirmOpen, setRegenerateConfirmOpen] = useState(false);
  const [pivotsDismissedForMsgId, setPivotsDismissedForMsgId] = useState<string | null>(null);
  const [deepResearchMode, setDeepResearchMode] = useState(false);
  const [councilMode, setCouncilMode] = useState(false);
  const [brokenImageUrls, setBrokenImageUrls] = useState<Record<string, true>>({});
  const [previewImage, setPreviewImage] = useState<AiSearchImage | null>(null);
  const [insertedImageUrl, setInsertedImageUrl] = useState<string | null>(null);
  const [imageInsertPending, setImageInsertPending] = useState(false);
  const [imageInsertError, setImageInsertError] = useState<string | null>(null);

  // Track doc mutation version so Undo button is ONLY active on the latest AI mutation
  // before any manual user edit, and pivot chips gently fade out once the user starts editing manually.
  const docVersionRef = useRef(0);
  const prevDocRef = useRef(doc);
  const aiMutatingRef = useRef(false);
  const [docVersion, setDocVersion] = useState(0);
  const [latestMutationMeta, setLatestMutationMeta] = useState<{
    messageId: string;
    docVersion: number;
  } | null>(null);

  useEffect(() => {
    if (prevDocRef.current === doc) return;
    prevDocRef.current = doc;
    docVersionRef.current += 1;
    // Skip redundant React re-renders of the entire chat panel on every streaming doc patch;
    // docVersion is synced once when the AI turn finishes.
    if (aiMutatingRef.current) return;
    const nextVer = docVersionRef.current;
    setDocVersion(nextVer);
    // Manual edit detected: dismiss latest pivot chips
    const latestPivotMsg = [...messagesRef.current]
      .reverse()
      .find((m) => m.role === "assistant" && (m.pivotSuggestions?.length ?? 0) > 0);
    if (latestPivotMsg) {
      setPivotsDismissedForMsgId(latestPivotMsg.id);
    }
  }, [doc]);

  // Explicit user toggle for Spatial Diff review mode (null = auto-protect multi-branch edits on rich maps)
  const [explicitReviewMode, setExplicitReviewMode] = useState<boolean | null>(() => {
    try {
      const saved = localStorage.getItem("loomind:spatial-diff-review");
      if (saved === "1") return true;
      if (saved === "0") return false;
      return null;
    } catch {
      return null;
    }
  });
  const listRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const composingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const messagesRef = useRef<AiChatMessage[]>(messages);
  const onMessagesChangeRef = useRef(onMessagesChange);
  onMessagesChangeRef.current = onMessagesChange;
  const lastNotifiedMessagesRef = useRef<AiChatMessage[] | null>(null);
  const consumedQueuedRequest = useRef<QueuedAiRequest | undefined>(undefined);

  const notifyParentMessages = useCallback((next: AiChatMessage[]) => {
    if (lastNotifiedMessagesRef.current === next) return;
    lastNotifiedMessagesRef.current = next;
    onMessagesChangeRef.current?.(next);
  }, []);

  // Stream completion may arrive before React renders the preceding events.
  // Keep the terminal/persisted snapshot current independently of rendering.
  // During 60fps delta/step animation frames, pass `{ notifyParent: false }` so parent
  // MindmapEditor does not re-render on every token delta; meaningful state transitions
  // and terminal/unmount boundaries notify `onMessagesChange` immediately.
  const updateMessages = useCallback(
    (
      update: AiChatMessage[] | ((previous: AiChatMessage[]) => AiChatMessage[]),
      options?: { notifyParent?: boolean },
    ) => {
      const next = typeof update === "function" ? update(messagesRef.current) : update;
      messagesRef.current = next;
      setMessages(next);
      if (options?.notifyParent !== false) {
        notifyParentMessages(next);
      }
    },
    [notifyParentMessages],
  );

  const persistSnapshot = useCallback((nextMessages: AiChatMessage[]) => {
    if (!chatPersistence || readOnly) return;
    void chatPersistence.saveMessages(nextMessages);
  }, [chatPersistence, readOnly]);

  useEffect(() => {
    mountedRef.current = true;
    notifyParentMessages(messagesRef.current);
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (lastNotifiedMessagesRef.current !== messagesRef.current) {
        lastNotifiedMessagesRef.current = messagesRef.current;
        onMessagesChangeRef.current?.(messagesRef.current);
      }
    };
  }, [notifyParentMessages]);

  useEffect(() => {
    if (sourceTaskRestoreRequired) abortRef.current?.abort();
  }, [sourceTaskRestoreRequired]);

  useEffect(() => () => { abortRef.current?.abort(); }, [sourceSession?.task.taskId, sourceSession?.task.selectionHash, sourceSession?.task.mode]);

  // Load persisted messages (local cache immediately, then remote cloud sync)
  useEffect(() => {
    setHistoryLoading(Boolean(chatPersistence?.loadRemote) && !skipInitialHistoryLoadRef.current);
    if (!chatPersistence) return;
    let active = true;
    const cached = chatPersistence.loadCached?.() ?? [];
    if (cached.length > 0) {
      updateMessages((prev) => {
        if (prev.some((m) => m.pending)) return prev;
        return cached;
      });
    }
    if (chatPersistence.loadRemote) {
      void chatPersistence.loadRemote().then((remote) => {
        if (!active || !remote) return;
        updateMessages((prev) => {
          // Never wipe out in-flight or freshly completed local turns with a stale/empty remote snapshot
          if (prev.length > 0) {
            const existingIds = new Set(prev.map((m) => m.id));
            const prefix = remote.filter((m) => !existingIds.has(m.id));
            return prefix.length > 0 ? [...prefix, ...prev] : prev;
          }
          return remote;
        });
      }).catch(() => { /* Keep the local thread on a remote read failure. */ })
        .finally(() => { if (active) setHistoryLoading(false); });
    }
    return () => { active = false; };
  }, [chatPersistence, updateMessages]);

  useEffect(() => {
    const restored = messages.flatMap((message) => message.pending ? [] : message.proposals ?? []);
    if (restored.length) onAddProposals?.(restored);
  }, [messages, onAddProposals]);

  // Keep message-embedded proposal statuses in sync when the user accepts/rejects Spatial Diff proposals
  useEffect(() => {
    if (!pendingProposals || pendingProposals.length === 0) return;
    const statusById = new Map(pendingProposals.map((p) => [p.id, p]));
    updateMessages((prev) => {
      let changed = false;
      const next = prev.map((m) => {
        if (!m.proposals?.length) return m;
        let msgChanged = false;
        const nextProps = m.proposals.map((prop) => {
          const live = statusById.get(prop.id);
          if (live && (live.status !== prop.status || live.reviewReason !== prop.reviewReason || live.acceptedState !== prop.acceptedState)) {
            msgChanged = true;
            return live;
          }
          return prop;
        });
        if (!msgChanged) return m;
        changed = true;
        return { ...m, proposals: nextProps };
      });
      if (changed) persistSnapshot(next);
      return changed ? next : prev;
    });
  }, [pendingProposals, updateMessages, persistSnapshot]);

  const sheet = useMemo(
    () => doc.sheets.find((s) => s.id === doc.activeSheetId) ?? doc.sheets[0],
    [doc],
  );
  const totalTopicCount = useMemo(() => countTopicSubtree(sheet.rootTopic), [sheet.rootTopic]);
  const sheetTopicIds = useMemo(() => new Set(collectAllTopics(sheet).keys()), [sheet]);
  const hasTopic = useCallback((topicId: string) => sheetTopicIds.has(topicId), [sheetTopicIds]);
  const isSingleTopicSheet =
    sheet.rootTopic.children.length === 0 &&
    sheet.floatingTopics.length === 0 &&
    sheet.summaries.length === 0;
  const isGenerationSeed = seedTitle !== undefined && isSingleTopicSheet &&
    sheet.boundaries.length === 0 && sheet.relationships.length === 0 &&
    richTextToPlainText(sheet.rootTopic.title) === seedTitle &&
    Object.keys(sheet.rootTopic).every((key) => key === "id" || key === "title" || key === "children") &&
    !sheet.rootTopic.title.content.some((paragraph) => paragraph.content?.some((node) => node.marks?.length)) &&
    !messages.some((message) => message.mutation?.targetTopicId === sheet.rootTopic.id);

  const reviewMode = explicitReviewMode === null && sourceSession && !isGenerationSeed && onAddProposals ? true : shouldAutoEnableSpatialDiff({
    intent: isGenerationSeed ? "generate_map" : "chat",
    explicitReviewMode,
    topicCount: totalTopicCount,
    hasProposalHandler: Boolean(onAddProposals),
  });

  const toggleReviewMode = () => {
    const next = !reviewMode;
    setExplicitReviewMode(next);
    try {
      localStorage.setItem("loomind:spatial-diff-review", next ? "1" : "0");
    } catch {
      // Ignore storage errors
    }
  };

  const activeTopicId = !ignoreSelection && selectedTopicIds.length > 0 ? selectedTopicIds[0] : null;
  const activeTopic = activeTopicId ? findTopicLocation(sheet, activeTopicId)?.topic : undefined;
  const activeTopicTitle = activeTopic ? richTextToPlainText(activeTopic.title) || t.a11y.untitledTopic : null;

  const pastedPreview = useMemo(() => buildChatSourcePassages(input), [input]);

  const selectedTopicKey = selectedTopicIds.join(",");
  useEffect(() => {
    setIgnoreSelection(false);
  }, [selectedTopicKey]);

  const scrollRafRef = useRef<number | null>(null);
  const handleListScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    stickToBottomRef.current = isNearChatScrollBottom(e.currentTarget);
  }, []);

  useEffect(() => {
    if (!listRef.current || !stickToBottomRef.current) return;
    if (scrollRafRef.current !== null) return;
    const schedule = typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0) as unknown as number;
    scrollRafRef.current = schedule(() => {
      scrollRafRef.current = null;
      if (listRef.current && stickToBottomRef.current) {
        listRef.current.scrollTop = listRef.current.scrollHeight;
      }
    });
  }, [messages]);

  useEffect(() => () => {
    if (scrollRafRef.current !== null && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    stickToBottomRef.current = true;
    if (readOnly) return;
    const frame = requestAnimationFrame(() => {
      const input = inputRef.current;
      const opener = openerRef?.current;
      if (openerRef) openerRef.current = null;
      if (!input) return;
      const { activeElement, body, documentElement } = input.ownerDocument;
      if (activeElement && activeElement !== body && activeElement !== documentElement && activeElement !== opener) return;
      input.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [open, readOnly, openerRef]);

  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const onFocusTopicRef = useRef(onFocusTopic);
  onFocusTopicRef.current = onFocusTopic;

  const focusTopic = useCallback((topicId: string) => {
    if (!hasTopic(topicId)) return;
    selectTopics([topicId]);
    if (onFocusTopicRef.current) {
      onFocusTopicRef.current(topicId);
      return;
    }
    const node = layoutRef.current.nodes.get(topicId);
    if (node) {
      const scale = storeApi.getState().camera.scale;
      const vw = Math.max(320, window.innerWidth - 360);
      const vh = Math.max(320, window.innerHeight - 80);
      setCamera({
        x: vw / 2 - (node.contentBox.x + node.contentBox.width / 2) * scale,
        y: vh / 2 - (node.contentBox.y + node.contentBox.height / 2) * scale,
      });
    }
  }, [hasTopic, selectTopics, setCamera, storeApi]);

  const imagePersistenceStep = (result: AiImagePersistenceResult, alreadySaved = 0): AiExecutionStep => ({
    id: "media-persist", phase: "execute", status: result.failed ? "error" : "done",
    title: t.aiChat.imageSaved(alreadySaved + result.saved, result.failed),
    ...(result.failed ? { detail: t.aiChat.imageSaveFailure } : {}),
    count: alreadySaved + result.saved, images: result.images,
  });

  const retryImagePersistence = async (msg: AiChatMessage) => {
    if (busy || readOnly) return;
    const previous = msg.steps?.find((step) => step.id === "media-persist");
    if (!previous?.images?.length) return;
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const result = await persistAiImages(adapter, sheet.id, {
        signal: controller.signal,
        proxyUrlBuilder: aiRuntime?.imageProxyUrlBuilder,
        onlyUrls: new Set(previous.images.map((image) => image.imageUrl)),
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      const step = imagePersistenceStep(result, previous.count ?? 0);
      step.images = previous.images;
      const next = messagesRef.current.map((message) => message.id === msg.id
        ? { ...message, steps: upsertStepList(message.steps, step) } : message);
      updateMessages(next);
      persistSnapshot(next);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current) setBusy(false);
    }
  };

  const executePrompt = async (
    rawText: string | undefined,
    explicitAction?: NodeAiActionKind | "generate_map",
    extras?: ExecutePromptExtras,
  ) => {
    if (restoringContext) return;
    const activeSource = extras?.sourceTask && extras.sourcePassages
      ? { task: extras.sourceTask, sourcePassages: extras.sourcePassages, prompt: rawText?.trim() ?? "" }
      : sourceSessionRef.current;
    const priorTaskId = extras?.sourceTaskId ?? [...messagesRef.current].reverse().find((message) => message.sourceTaskId)?.sourceTaskId;
    if (sourceError || sourceTaskRestoreRequired || (priorTaskId && !activeSource) ||
        (extras?.sourceTaskId && activeSource?.task.taskId !== extras.sourceTaskId)) {
      setSourceRequestError(true);
      return;
    }
    setSourceRequestError(false);
    const rawTrimmed = rawText?.trim() ?? "";
    const sliced = activeSource ? { prompt: rawTrimmed, sourcePassages: activeSource.sourcePassages } : extras?.sourcePassages
      ? { prompt: rawTrimmed, sourcePassages: extras.sourcePassages }
      : buildChatSourcePassages(rawTrimmed);
    const question = sliced.prompt;
    const text =
      extras?.displayText ||
      question ||
      (explicitAction && explicitAction !== "generate_map" ? t.aiChat.quickActions[explicitAction].prompt : "");
    if ((!text && !(sliced.sourcePassages && sliced.sourcePassages.length > 0)) || busy || readOnly) return;

    const intent = explicitAction ?? (isGenerationSeed ? "generate_map" : "chat");
    const targetId =
      intent === "generate_map"
        ? undefined
        : extras?.forceTargetTopicId ?? activeTopicId ?? undefined;
    const targetTopic = targetId ? findTopicLocation(sheet, targetId)?.topic : undefined;
    const targetTopicTitle = targetTopic
      ? richTextToPlainText(targetTopic.title) || t.a11y.untitledTopic
      : activeTopicTitle;
    const contextLabel = targetId && targetTopicTitle
      ? selectedTopicIds.length > 1 && !extras?.forceTargetTopicId
        ? t.aiChat.multiContext(targetTopicTitle, selectedTopicIds.length)
        : targetTopicTitle
      : undefined;

    const nowIso = new Date().toISOString();
    const userMsgId = `u-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const assistantMsgId = `a-${Date.now() + 1}-${Math.random().toString(36).slice(2, 6)}`;
    const scopedMessages = activeSource
      ? messagesRef.current.filter((message) => message.sourceTaskId === activeSource.task.taskId)
      : messagesRef.current;
    const attemptStartedAt = performance.now();
    if (activeSource && scopedMessages.length === 0) {
      emitDecisionTaskEvent(onDecisionTaskEvent, { type: "task_started", taskId: activeSource.task.taskId,
        sourceCount: activeSource.task.sources.length, passageCount: activeSource.sourcePassages.length,
        sourceMode: activeSource.task.mode });
    }
    if (activeSource && extras?.approvedOutline) {
      emitDecisionTaskEvent(onDecisionTaskEvent, { type: "outline_confirmed", taskId: activeSource.task.taskId });
    }
    const history = buildMultiTurnChatHistory(scopedMessages, activeSource ? undefined : pendingProposals);
    const effectiveSourcePassages =
      sliced.sourcePassages && sliced.sourcePassages.length > 0
        ? sliced.sourcePassages
        : intent === "chat"
          ? resolveReusableSourcePassages(undefined, messagesRef.current)
          : undefined;

    const userMessage: AiChatMessage = {
      id: userMsgId,
      role: "user",
      content: text,
      contextLabel,
      ...(activeSource ? { sourceTaskId: activeSource.task.taskId } : {}),
      createdAt: nowIso,
    };
    const pendingAssistant: AiChatMessage = {
      id: assistantMsgId,
      role: "assistant",
      content: t.aiChat.pending,
      status: "running",
      pending: true,
      steps: [],
      requestPrompt: rawTrimmed || question || text,
      requestAction: intent,
      ...(activeSource ? { sourceTaskId: activeSource.task.taskId } : {}),
      ...(targetId ? { requestTargetTopicId: targetId } : {}),
      ...(sliced.sourcePassages && sliced.sourcePassages.length > 0
        ? { requestSourcePassages: sliced.sourcePassages }
        : {}),
      createdAt: nowIso,
    };

    stickToBottomRef.current = true;
    updateMessages((prev) => [...prev, userMessage, pendingAssistant]);
    setInput("");
    setBusy(true);
    setPivotsDismissedForMsgId(null);
    aiMutatingRef.current = true;
    onAiStreamingChange?.({ active: true, mode: intent === "generate_map" ? "full" : "branch" });

    const controller = new AbortController();
    abortRef.current = controller;
    const startingNodes = countTopicSubtree(sheet.rootTopic);
    let sawMapMutation = false;
    const deltaBuffer = createAiMessageBuffer((text) => {
      if (!mountedRef.current || controller.signal.aborted) return;
      updateMessages(
        (prev) => prev.map((m) => (m.id === assistantMsgId ? { ...m, content: text } : m)),
        { notifyParent: false },
      );
    });
    const pendingStepsQueue: AiExecutionStep[] = [];
    let stepFlushRaf: number | null = null;
    const flushPendingSteps = () => {
      if (stepFlushRaf !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(stepFlushRaf);
        stepFlushRaf = null;
      }
      if (pendingStepsQueue.length === 0) return;
      const batch = pendingStepsQueue.splice(0, pendingStepsQueue.length);
      if (!mountedRef.current || controller.signal.aborted) return;
      updateMessages(
        (prev) =>
          prev.map((m) => {
            if (m.id !== assistantMsgId) return m;
            let steps = m.steps;
            for (const st of batch) steps = upsertStepList(steps, st);
            return { ...m, steps };
          }),
        { notifyParent: false },
      );
    };
    const disposeStepBuffer = () => {
      if (stepFlushRaf !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(stepFlushRaf);
        stepFlushRaf = null;
      }
      pendingStepsQueue.length = 0;
    };
    const scheduleStepUpdate = (step: AiExecutionStep) => {
      pendingStepsQueue.push(step);
      if (stepFlushRaf !== null) return;
      if (typeof requestAnimationFrame === "function") {
        stepFlushRaf = requestAnimationFrame(() => {
          stepFlushRaf = null;
          flushPendingSteps();
        });
      } else {
        flushPendingSteps();
      }
    };
    controller.signal.addEventListener("abort", deltaBuffer.dispose, { once: true });
    controller.signal.addEventListener("abort", disposeStepBuffer, { once: true });

    const effectiveReviewMode = explicitReviewMode === null && activeSource && intent !== "generate_map" && onAddProposals ? true : shouldAutoEnableSpatialDiff({
      intent,
      explicitReviewMode,
      topicCount: startingNodes,
      hasProposalHandler: Boolean(onAddProposals),
    });

    const onEvent = (ev: AiStreamEvent) => {
      if ((ev.event === "meta" || ev.event === "clarify" || ev.event === "outline_draft") && ev.data.sourceTask && activeSource) {
        const receipt = ev.data.sourceTask;
        if (receipt.taskId === activeSource.task.taskId && receipt.selectionHash === activeSource.task.selectionHash &&
            (!sourceSessionRef.current || sourceSessionRef.current.task.taskId === activeSource.task.taskId)) {
          const next = { ...activeSource, task: { ...activeSource.task, continuationToken: receipt.continuationToken } };
          sourceSessionRef.current = next;
          onSourceSessionChange?.(next);
        }
      }
      if (ev.event === "meta" && aiRuntime?.onMeta) {
        aiRuntime.onMeta(ev.data);
      } else if (ev.event === "intent_spec") {
        updateMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, intentSpec: ev.data.spec } : m)),
        );
      } else if (ev.event === "clarify") {
        updateMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? { ...m, intentSpec: ev.data.spec, clarification: ev.data }
              : m,
          ),
        );
      } else if (ev.event === "outline_draft") {
        updateMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId
              ? { ...m, intentSpec: ev.data.spec, outlineDraft: ev.data }
              : m,
          ),
        );
      } else if (ev.event === "pivot_suggestions") {
        updateMessages((prev) =>
          prev.map((m) =>
            m.id === assistantMsgId ? { ...m, pivotSuggestions: ev.data.suggestions } : m,
          ),
        );
      } else if (ev.event === "plan") {
        updateMessages((prev) =>
          prev.map((m) => (m.id === assistantMsgId ? { ...m, plan: ev.data } : m)),
        );
      } else if (ev.event === "step") {
        scheduleStepUpdate(ev.data);
      } else if (ev.event === "message_delta" && ev.data.delta) {
        deltaBuffer.append(ev.data.delta);
      } else if (ev.event === "map_patch") {
        sawMapMutation = true;
      }
    };

    try {
      const effectiveResearchMode =
        activeSource?.task.mode === "sources_only" ? undefined : extras?.userIntentHints?.researchMode ??
        (intent === "deepDive" || deepResearchMode ? "deep" : undefined);
      const effectiveCouncilMode =
        extras?.userIntentHints?.councilMode ??
        (councilMode && aiRuntime?.config?.multiModelCouncilAvailable ? true : undefined);
      const result = await executeRemoteAiStream({
        adapter,
        sheetId: sheet.id,
        layout,
        intent,
        prompt: question || "",
        locale,
        transport: aiRuntime?.transport,
        tier: aiRuntime?.tier ?? "free",
        targetTopicId: targetId,
        selectedTopicIds: targetId ? (extras?.forceTargetTopicId ? [targetId] : selectedTopicIds) : [],
        history,
        sourcePassages: effectiveSourcePassages,
        ...(activeSource ? {
          sourceTask: activeSource.task,
          sourceTaskContinuation: activeSource.task.continuationToken ? (extras?.sourceTaskContinuation ?? "edit") : undefined,
        } : {}),
        userIntentHints: extras?.userIntentHints,
        confirmedIntentSpec: extras?.confirmedIntentSpec,
        clarificationAnswers: extras?.clarificationAnswers,
        approvedOutline: extras?.approvedOutline,
        steer: extras?.steer,
        skipClarify: extras?.skipClarify,
        researchMode: effectiveResearchMode,
        councilMode: effectiveCouncilMode,
        reviewMode: effectiveReviewMode,
        signal: controller.signal,
        onEvent,
        finalizeAppliedImages: async (coalesceKey) => {
          if (Object.values(adapter.getDocument().assets).some((asset) => asset.resourceId.startsWith("img-web-") && asset.externalUrl && !asset.dataBase64)) {
            onEvent({ event: "step", data: { id: "media-persist", phase: "execute", status: "running", title: t.aiChat.imageSaving } });
          }
          const persisted = await persistAiImages(adapter, sheet.id, {
            signal: controller.signal,
            proxyUrlBuilder: aiRuntime?.imageProxyUrlBuilder,
            commandOptions: { coalesceKey, coalesceWindowMs: null },
          });
          return persisted.images.length ? imagePersistenceStep(persisted) : undefined;
        },
      });

      // The SDK result contains every delta; a queued preview must not overwrite it.
      flushPendingSteps();
      deltaBuffer.dispose();
      if (activeSource) emitCompletedDecisionGeneration(onDecisionTaskEvent, activeSource.task.taskId,
        result, Math.round(performance.now() - attemptStartedAt));
      if (result.proposals && result.proposals.length > 0) {
        onAddProposals?.(result.proposals);
      }

      if (!mountedRef.current) return;
      const applied = result.appliedCount > 0;
      const finalDocVersion = docVersionRef.current + (applied && prevDocRef.current !== storeApi.getState().doc ? 1 : 0);
      if (applied) {
        setLatestMutationMeta({ messageId: assistantMsgId, docVersion: finalDocVersion });
      }

      const nextMessages = messagesRef.current.map((m) =>
        m.id !== assistantMsgId
          ? m
          : {
              ...m,
              pending: false,
              status: "done" as const,
              content: result.message,
              plan: result.plan ?? m.plan,
              steps: result.steps ?? m.steps,
              outcome: result.outcome,
              proposals: result.proposals,
              intentSpec: result.intentSpec ?? m.intentSpec,
              clarification: result.clarification ?? m.clarification,
              outlineDraft: result.outlineDraft ?? m.outlineDraft,
              pivotSuggestions: result.pivotSuggestions ?? m.pivotSuggestions,
              mutation: applied
                ? {
                    summary:
                      intent === "generate_map"
                        ? result.summary
                        : t.aiChat.canvasUpdated(result.summary || result.message),
                    targetTopicId: targetId ?? sheet.rootTopic.id,
                    appliedDocVersion: finalDocVersion,
                  }
                : undefined,
            },
      );
      updateMessages(nextMessages);
      persistSnapshot(nextMessages);
    } catch (err) {
      flushPendingSteps();
      deltaBuffer.dispose();
      if (activeSource) {
        const code = err instanceof AiClientError ? err.code : undefined;
        const cancelled = code === "ABORTED" || controller.signal.aborted;
        emitDecisionTaskEvent(onDecisionTaskEvent, { type: "generation_failed", taskId: activeSource.task.taskId,
          durationMs: Math.round(performance.now() - attemptStartedAt), outcome: cancelled ? "cancelled" : "failed",
          failure: cancelled ? "cancelled" : code === "SOURCE_BUDGET_EXCEEDED" ? "budget"
            : code?.startsWith("SOURCE_") ? "source_unavailable" : code?.startsWith("UPSTREAM_") ? "provider" : "other" });
      }
      if (!mountedRef.current) return;
      if (err instanceof AiClientError && err.code === "ABORTED") {
        const curSheet = storeApi.getState().doc.sheets.find((s) => s.id === sheet.id) ?? sheet;
        const keptNodes = countTopicSubtree(curSheet.rootTopic);
        const partialCount = sawMapMutation ? keptNodes : Math.max(0, keptNodes - startingNodes);
        if (partialCount > 0) {
          const stoppedDocVer = docVersionRef.current + (prevDocRef.current !== storeApi.getState().doc ? 1 : 0);
          setLatestMutationMeta({ messageId: assistantMsgId, docVersion: stoppedDocVer });
        }
        const nextMessages = messagesRef.current.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                pending: false,
                status: "stopped" as const,
                content: t.aiChat.stoppedNotice,
                partialNodeCount: partialCount,
                steps: (m.steps ?? []).map((s) =>
                  s.status === "running" ? { ...s, status: "error" as const } : s,
                ),
              }
            : m,
        );
        updateMessages(nextMessages);
        persistSnapshot(nextMessages);
      } else {
        const msg = err instanceof Error ? err.message : t.aiChat.errorFallback;
        const errCode = err instanceof AiClientError ? err.code : undefined;
        const isRateLimited = errCode === "RATE_LIMITED";
        const showUpgrade =
          Boolean(aiRuntime?.onUpgradeToPro) &&
          (isRateLimited || errCode === "AUTH_REQUIRED");
        if (
          aiRuntime?.onRefreshConfig &&
          (isRateLimited ||
            (errCode && ["UPSTREAM_ERROR", "UPSTREAM_TIMEOUT", "INVALID_OUTPUT"].includes(errCode)))
        ) {
          aiRuntime.onRefreshConfig();
        }
        // Keep the user's input intact if they haven't typed anything new
        setInput((cur) => (cur.trim() ? cur : rawTrimmed));
        const nextMessages = messagesRef.current.map((m) =>
          m.id === assistantMsgId
            ? {
                ...m,
                pending: false,
                status: "error" as const,
                errorCode: errCode,
                content: t.aiChat.errorPrefix(msg),
                upgradePrompt: showUpgrade,
                steps: (m.steps ?? []).map((s) =>
                  s.status === "running" ? { ...s, status: "error" as const } : s,
                ),
              }
            : m,
        );
        updateMessages(nextMessages);
        persistSnapshot(nextMessages);
      }
    } finally {
      disposeStepBuffer();
      deltaBuffer.dispose();
      controller.signal.removeEventListener("abort", deltaBuffer.dispose);
      controller.signal.removeEventListener("abort", disposeStepBuffer);
      if (abortRef.current === controller) abortRef.current = null;
      if (mountedRef.current) {
        notifyParentMessages(messagesRef.current);
        setBusy(false);
        setDocVersion(docVersionRef.current);
      }
      onAiStreamingChange?.({ active: false, mode: null });
      // Release aiMutating flag after React finishes committing the final doc state,
      // and sync React's docVersion with docVersionRef so Undo matches latestMutationMeta.docVersion.
      requestAnimationFrame(() => {
        aiMutatingRef.current = false;
        if (mountedRef.current) {
          setDocVersion(docVersionRef.current);
        }
      });
    }
  };

  useEffect(() => {
    if (!open || readOnly || !queuedRequest || sourceLoading || historyLoading) return;
    if (consumedQueuedRequest.current === queuedRequest) return;
    if (queuedRequest.type === "focus") {
      if (queuedRequest.topicId) selectTopics([queuedRequest.topicId]);
      setIgnoreSelection(false);
      inputRef.current?.focus();
    } else {
      if (busy) return;
      consumedQueuedRequest.current = queuedRequest;
      if (queuedRequest.topicId) selectTopics([queuedRequest.topicId]);
      void executePrompt(queuedRequest.prompt, queuedRequest.explicitAction, {
        userIntentHints: queuedRequest.payload?.userIntentHints,
        sourcePassages: queuedRequest.payload?.sourcePassages,
        sourceTask: queuedRequest.payload?.sourceTask,
        skipClarify: queuedRequest.payload?.skipClarify,
        forceTargetTopicId: queuedRequest.topicId,
      });
    }
    onConsumeQueuedRequest?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, readOnly, busy, queuedRequest, sourceLoading, historyLoading]);

  const insertTargetTopicId = activeTopicId ?? sheet.rootTopic.id;
  const insertTargetTopicTitle =
    activeTopicTitle ?? (richTextToPlainText(sheet.rootTopic.title) || t.a11y.untitledTopic);

  const markImageBroken = useCallback((url: string) => {
    setBrokenImageUrls((prev) => (prev[url] ? prev : { ...prev, [url]: true }));
  }, []);

  const attachSearchImageToTopic = async (img: AiSearchImage) => {
    if (readOnly || busy || imageInsertPending) return;
    const targetId = hasTopic(insertTargetTopicId) ? insertTargetTopicId : sheet.rootTopic.id;
    const startingSheet = adapter.getDocument().sheets.find((entry) => entry.id === sheet.id);
    const startingImage = startingSheet && findTopicLocation(startingSheet, targetId)?.topic.image;
    const attachment = buildExternalImageAttachment({
      url: img.imageUrl,
      sourceUrl: img.sourceUrl,
      alt: img.title,
      pos: "top",
    });
    if (!attachment) return;
    setImageInsertPending(true);
    setImageInsertError(null);
    const prepared = await prepareAiImage(attachment.asset, { proxyUrlBuilder: aiRuntime?.imageProxyUrlBuilder });
    if (!mountedRef.current) return;
    setImageInsertPending(false);
    if (!prepared.ok) {
      setImageInsertError(img.imageUrl);
      return;
    }
    const currentSheet = adapter.getDocument().sheets.find((entry) => entry.id === sheet.id);
    const currentTarget = currentSheet && findTopicLocation(currentSheet, targetId)?.topic;
    if (!currentTarget || currentTarget.image !== startingImage) return;
    const rejected = adapter.applyCommand({
      type: "topic/setImage",
      sheetId: sheet.id,
      topicId: targetId,
      image: { ...attachment.image, width: prepared.displayWidth, height: prepared.displayHeight },
      asset: prepared.asset,
    });
    if (rejected) {
      setImageInsertError(img.imageUrl);
      return;
    }
    setInsertedImageUrl(img.imageUrl);
    window.setTimeout(() => {
      setInsertedImageUrl((cur) => (cur === img.imageUrl ? null : cur));
    }, 1800);
  };

  const executePromptRef = useRef(executePrompt);
  executePromptRef.current = executePrompt;
  const retryImagePersistenceRef = useRef(retryImagePersistence);
  retryImagePersistenceRef.current = retryImagePersistence;
  const attachSearchImageRef = useRef(attachSearchImageToTopic);
  attachSearchImageRef.current = attachSearchImageToTopic;
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const localeRef = useRef(locale);
  localeRef.current = locale;
  const tRef = useRef(t);
  tRef.current = t;
  const hasTopicRef = useRef(hasTopic);
  hasTopicRef.current = hasTopic;

  const handleToggleExpandedRun = useCallback((msgId: string, nextExpanded: boolean) => {
    setExpandedRuns((prev) => ({ ...prev, [msgId]: nextExpanded }));
  }, []);

  const handlePreviewImage = useCallback((img: AiSearchImage) => {
    setPreviewImage(img);
  }, []);

  const handleAttachSearchImage = useCallback((img: AiSearchImage) => {
    void attachSearchImageRef.current(img);
  }, []);

  const handleRetryImagePersistence = useCallback((msg: AiChatMessage) => {
    void retryImagePersistenceRef.current(msg);
  }, []);

  const handlePivotAssumption = useCallback(
    (msg: AiChatMessage, prompt: string, steer?: AiSteerInput, displayText?: string) => {
      const reusablePassages = resolveReusableSourcePassages(msg, messagesRef.current);
      void executePromptRef.current(prompt, "generate_map", {
        sourceTaskId: msg.sourceTaskId,
        sourceTaskContinuation: "edit",
        skipClarify: true,
        confirmedIntentSpec: msg.intentSpec,
        ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
        ...(steer ? { steer } : {}),
        ...(displayText ? { displayText } : {}),
      });
    },
    [],
  );

  const handleSubmitClarify = useCallback(
    (msg: AiChatMessage, answers: Record<string, string>, displaySummary?: string) => {
      const origPrompt = msg.requestPrompt || msg.clarification!.spec.topic;
      const reusablePassages = resolveReusableSourcePassages(msg, messagesRef.current);
      void executePromptRef.current(origPrompt, "generate_map", {
        confirmedIntentSpec: msg.clarification!.spec,
        sourceTaskId: msg.sourceTaskId,
        sourceTaskContinuation: "clarify",
        clarificationAnswers: answers,
        ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
        skipClarify: true,
        displayText: displaySummary || Object.values(answers).join(" · "),
      });
    },
    [],
  );

  const handleSkipClarify = useCallback((msg: AiChatMessage) => {
    const origPrompt = msg.requestPrompt || msg.clarification!.spec.topic;
    const reusablePassages = resolveReusableSourcePassages(msg, messagesRef.current);
    void executePromptRef.current(origPrompt, "generate_map", {
      confirmedIntentSpec: msg.clarification!.spec,
      sourceTaskId: msg.sourceTaskId,
      sourceTaskContinuation: "clarify",
      ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
      skipClarify: true,
      displayText: tRef.current.aiChat.clarifySkip,
    });
  }, []);

  const handleConfirmOutline = useCallback((msg: AiChatMessage, approved: OutlineDraft) => {
    const origPrompt = msg.requestPrompt || msg.outlineDraft!.spec.topic;
    const reusablePassages = resolveReusableSourcePassages(msg, messagesRef.current);
    void executePromptRef.current(origPrompt, "generate_map", {
      confirmedIntentSpec: msg.outlineDraft!.spec,
      sourceTaskId: msg.sourceTaskId,
      sourceTaskContinuation: "outline",
      approvedOutline: approved,
      ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
      skipClarify: true,
      displayText: `${tRef.current.aiChat.outlineConfirm.replace(" ↵", "")} (${approved.branches.length})`,
    });
  }, []);

  const handleRetryMessage = useCallback((msg: AiChatMessage) => {
    const reusablePassages = resolveReusableSourcePassages(msg, messagesRef.current);
    const retryExtras: ExecutePromptExtras = {
      sourceTaskId: msg.sourceTaskId,
      sourceTaskContinuation: "retry",
      ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
      ...(msg.requestTargetTopicId && hasTopicRef.current(msg.requestTargetTopicId)
        ? { forceTargetTopicId: msg.requestTargetTopicId }
        : {}),
    };
    void executePromptRef.current(
      msg.requestPrompt,
      resolveRetryExplicitAction(msg.requestAction),
      Object.keys(retryExtras).length > 0 ? retryExtras : undefined,
    );
  }, []);

  const handleEditMessagePrompt = useCallback((msg: AiChatMessage) => {
    setInput(msg.requestPrompt ?? "");
    requestAnimationFrame(() => inputRef.current?.focus());
  }, []);

  const handleRetryWithoutSearch = useCallback((msg: AiChatMessage) => {
    const reusablePassages = resolveReusableSourcePassages(msg, messagesRef.current);
    void executePromptRef.current(
      msg.requestPrompt,
      resolveRetryExplicitAction(msg.requestAction),
      {
        userIntentHints: {
          groundingPolicy: reusablePassages?.length ? "user_sources_only" : "none",
        },
        ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
        skipClarify: true,
        ...(msg.requestTargetTopicId && hasTopicRef.current(msg.requestTargetTopicId)
          ? { forceTargetTopicId: msg.requestTargetTopicId }
          : {}),
      },
    );
  }, []);

  const handleContinueStopped = useCallback((msg: AiChatMessage) => {
    const reusablePassages = resolveReusableSourcePassages(msg, messagesRef.current);
    const curSheet = sheetRef.current;
    void executePromptRef.current(
      !isChineseLocale(localeRef.current)
        ? `Continue completing the remaining branches and details for "${msg.requestPrompt || richTextToPlainText(curSheet.rootTopic.title)}".`
        : `基于当前画布已完成的内容，继续补全「${msg.requestPrompt || richTextToPlainText(curSheet.rootTopic.title)}」尚未展开的分支与细节。`,
      undefined,
      {
        sourceTaskId: msg.sourceTaskId,
        sourceTaskContinuation: "retry",
        ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
      },
    );
  }, []);

  const handleUndoMutation = useCallback(() => {
    undo();
    setLatestMutationMeta(null);
  }, [undo]);

  const handleSelectPivot = useCallback(
    (
      suggestion: PivotSuggestion,
      sourceSpec?: MindmapIntentSpec,
      sourceMsg?: AiChatMessage,
    ) => {
      const action: NodeAiActionKind | "generate_map" =
        suggestion.action === "critique"
          ? "critique"
          : suggestion.action === "deepDive"
            ? "deepDive"
            : suggestion.action === "diverge"
              ? "diverge"
              : suggestion.action === "tasks"
                ? "tasks"
                : suggestion.action === "restyle"
                  ? "restyle"
                  : suggestion.action === "chat"
                    ? "expand"
                    : "generate_map";
      const explicit = suggestion.action === "chat" ? undefined : action;
      const reusablePassages = resolveReusableSourcePassages(sourceMsg, messagesRef.current);
      void executePromptRef.current(suggestion.prompt, explicit, {
        sourceTaskId: sourceMsg?.sourceTaskId,
        sourceTaskContinuation: "edit",
        displayText: suggestion.label,
        skipClarify: true,
        ...(sourceSpec && action === "generate_map" ? { confirmedIntentSpec: sourceSpec } : {}),
        ...(reusablePassages ? { sourcePassages: reusablePassages } : {}),
        steer: {
          goalArchetype: suggestion.goalArchetype,
          structure: suggestion.structure,
          granularity: suggestion.granularity,
          action: suggestion.action,
        },
      });
    },
    [],
  );

  const handleDismissPivots = useCallback((msgId: string) => {
    setPivotsDismissedForMsgId(msgId);
  }, []);

  if (!open) return null;

  const borderCls = "border-[var(--lm-border-subtle)]";
  const mutedTextCls = "text-[var(--lm-text-secondary)]";
  const isTrialMode = aiRuntime?.tier === "free";
  const trialRemaining = !readOnly && isTrialMode && aiRuntime?.config ? aiRuntime.config.remainingToday : null;
  const trialExhausted = trialRemaining !== null && trialRemaining <= 0;
  const webSearchRequired = Boolean(aiRuntime?.config?.webSearchRequired);
  const hasSourceSession = Boolean(sourceSession);
  const showSearchHint = Boolean(
    sourceSession?.task.mode !== "sources_only" &&
      aiRuntime?.tier === "pro" &&
      aiRuntime.config?.available &&
      !aiRuntime.config.isMock &&
      aiRuntime.config.webSearchAvailable !== false,
  );
  const searchHintText = aiRuntime?.config?.webSearchRequired
    ? (aiRuntime.config.imageSearchAvailable
        ? t.aiChat.requiredSearchHint
        : t.aiChat.requiredWebSearchOnlyHint)
    : t.aiChat.searchHint;
  const showDeepResearch = Boolean(
    aiRuntime?.tier === "pro" &&
      aiRuntime.config?.available &&
      sourceSession?.task.mode !== "sources_only" &&
      aiRuntime.config.webSearchAvailable !== false,
  );
  const showCouncil = Boolean(
    aiRuntime?.tier === "pro" &&
      aiRuntime.config?.available &&
      aiRuntime.config.multiModelCouncilAvailable,
  );
  const showReviewToggle = Boolean(!isGenerationSeed && onAddProposals);
  const showCritique = !isGenerationSeed;
  const showOptionsMenu = showDeepResearch || showCouncil || showReviewToggle || showCritique;
  const hasActiveModes = Boolean(
    (showDeepResearch && deepResearchMode) ||
      (showCouncil && councilMode) ||
      (showReviewToggle && reviewMode),
  );
  const showSourceRestoreAlert = Boolean(
    sourceLoading ||
      sourceError ||
      sourceRequestError ||
      sourceTaskRestoreRequired ||
      (messages.some((message) => message.sourceTaskId) && !sourceSession),
  );

  const undoableMsgId = resolveUndoableAiMessageId(messages, {
    canUndo,
    readOnly,
    currentDocVersion: docVersion,
    latestMutationMessageId: latestMutationMeta?.messageId ?? null,
    latestMutationDocVersion: latestMutationMeta?.docVersion ?? null,
  });

  // Identify the latest assistant message (for displaying live clarify/outline/pivot cards cleanly)
  const latestAssistantId = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === "assistant") return messages[i].id;
    }
    return null;
  })();

  const content = (
    <>
      {/* Unified Panel Header */}
      <div className={`flex h-10 shrink-0 items-center justify-between gap-2 border-b px-3 ${borderCls}`}>
        <div className="flex min-w-0 items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--lm-iris)]" />
          <span className="truncate text-[12.5px] font-semibold tracking-[-0.01em] text-[var(--lm-text-primary)]">
            {t.aiChat.title}
          </span>
          {readOnly ? (
            <span
              title={t.aiChat.readOnlyHint}
              className="inline-flex shrink-0 items-center rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-1.5 py-px text-[10px] font-medium text-[var(--lm-text-secondary)]"
            >
              {t.aiChat.readOnlyBadge}
            </span>
          ) : trialRemaining !== null ? (
            <span className="inline-flex shrink-0 items-center rounded-full border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-elevated)] px-2 py-px text-[10.5px] font-medium text-[var(--lm-text-primary)]">
              {t.aiChat.trialRemaining(trialRemaining)}
            </span>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {!readOnly && !isGenerationSeed && !trialExhausted && (
            <button
              type="button"
              disabled={promptBusy}
              onClick={() => setRegenerateConfirmOpen(true)}
              aria-label={t.aiChat.regenerate}
              title={t.aiChat.regenerate}
              className="inline-grid h-7 w-7 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] disabled:opacity-40 max-md:h-8 max-md:w-8"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
          )}
          {embedded && onToggleMobileSheetHeight && (
            <button
              type="button"
              onClick={onToggleMobileSheetHeight}
              aria-label={mobileSheetHeight === "full" ? t.aiChat.sheetHalf : t.aiChat.sheetExpand}
              title={mobileSheetHeight === "full" ? t.aiChat.sheetHalf : t.aiChat.sheetExpand}
              className="inline-grid h-8 w-8 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] md:hidden"
            >
              {mobileSheetHeight === "full" ? (
                <ChevronDown className="h-4 w-4" />
              ) : (
                <ChevronUp className="h-4 w-4" />
              )}
            </button>
          )}
          <button
            type="button"
            aria-label={t.aiChat.closeAria}
            onClick={onClose}
            className="inline-grid h-7 w-7 place-items-center rounded-md text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:h-8 max-md:w-8"
          >
            <X className="h-3.5 w-3.5 max-md:h-4 max-md:w-4" />
          </button>
        </div>
      </div>

      {/* Message Stream */}
      <div ref={listRef} onScroll={handleListScroll} className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3.5 py-3.5">
        {messages.length === 0 ? (
          <div
            className={`flex min-h-full flex-col justify-center ${
              readOnly || !isSingleTopicSheet ? "items-center text-center" : ""
            }`}
          >
            <div className="mb-3 inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[var(--lm-iris-border)] bg-[var(--lm-iris-soft)] text-[var(--lm-iris)]">
              <Sparkles className="h-4 w-4" />
            </div>
            <p className="text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--lm-text-primary)]">
              {readOnly ? t.aiChat.emptyReadOnlyTitle : t.aiChat.emptyTitle}
            </p>
            {readOnly && (
              <p className={`mt-1.5 max-w-[260px] text-[11px] leading-relaxed ${mutedTextCls}`}>
                {t.aiChat.readOnlyHint}
              </p>
            )}
            {!readOnly && isTrialMode && (
              <p className={`mt-1.5 text-[11.5px] leading-relaxed ${mutedTextCls}`}>
                {t.aiChat.trialEmptyHint}
              </p>
            )}
            {!readOnly && showSearchHint && (
              <p className={`mt-2 flex items-start gap-1.5 text-[11px] leading-relaxed text-[var(--lm-text-muted)] ${!isSingleTopicSheet ? "max-w-[260px] text-left" : ""}`}>
                <Globe className="mt-0.5 h-3 w-3 shrink-0 opacity-75" />
                <span>{searchHintText}</span>
              </p>
            )}
            {!readOnly && isGenerationSeed && (
              <div className="mt-4 grid grid-cols-1 gap-1.5">
                {t.aiChat.starterIdeas.map((idea) => (
                  <button
                    key={idea}
                    type="button"
                    disabled={promptBusy}
                    onClick={() => void executePrompt(idea)}
                    className="group flex items-center justify-between gap-2 rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/90 px-3 py-2 text-left text-[12px] text-[var(--lm-text-primary)] transition hover:border-[var(--lm-iris-border)] hover:bg-[var(--lm-iris-soft)]"
                  >
                    <span className="flex items-center gap-2">
                      <Sparkles className="h-3 w-3 shrink-0 opacity-60" />
                      <span>{idea}</span>
                    </span>
                    <ArrowUp className="h-3 w-3 shrink-0 rotate-45 opacity-0 transition group-hover:opacity-60" />
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : (
          messages.map((msg) => {
            const isLatestAssistant = msg.id === latestAssistantId;
            const canShowUndo = msg.id === undoableMsgId;
            const canUndoPartial = Boolean(
              canUndo &&
              latestMutationMeta?.messageId === msg.id &&
              docVersion === latestMutationMeta.docVersion,
            );
            const isRunning = Boolean(msg.pending || msg.status === "running");
            const visibleSteps = filterVisibleExecutionSteps(msg.steps);
            const defaultExpandedRun = shouldAutoExpandRunTrace(
              visibleSteps,
              Boolean(msg.plan?.goal),
              isRunning,
              msg.requestPrompt,
            );
            const isExpandedRun = expandedRuns[msg.id] ?? defaultExpandedRun;
            const showPivots =
              !readOnly &&
              !msg.pending &&
              isLatestAssistant &&
              pivotsDismissedForMsgId !== msg.id &&
              (msg.pivotSuggestions?.length ?? 0) > 0;

            return (
              <ChatMessageRow
                key={msg.id}
                msg={msg}
                isLatestAssistant={isLatestAssistant}
                canShowUndo={canShowUndo}
                canUndoPartial={canUndoPartial}
                showPivots={showPivots}
                isExpandedRun={isExpandedRun}
                isDark={isDark}
                busy={promptBusy}
                readOnly={readOnly}
                imageInsertPending={imageInsertPending}
                insertedImageUrl={insertedImageUrl}
                imageInsertError={imageInsertError}
                insertTargetTopicTitle={insertTargetTopicTitle}
                brokenImageUrls={brokenImageUrls}
                pendingProposals={msg.proposals?.length ? pendingProposals : undefined}
                webSearchRequired={webSearchRequired}
                hasSourceSession={hasSourceSession}
                onUpgradeToPro={aiRuntime?.onUpgradeToPro}
                hasTopic={hasTopic}
                onToggleExpandedRun={handleToggleExpandedRun}
                onFocusTopic={focusTopic}
                onPreviewImage={handlePreviewImage}
                onMarkImageBroken={markImageBroken}
                onAttachSearchImage={handleAttachSearchImage}
                onRetryImagePersistence={handleRetryImagePersistence}
                onAcceptProposal={onAcceptProposal}
                onRejectProposal={onRejectProposal}
                onPivotAssumption={handlePivotAssumption}
                onSubmitClarify={handleSubmitClarify}
                onSkipClarify={handleSkipClarify}
                onConfirmOutline={handleConfirmOutline}
                onRetryMessage={handleRetryMessage}
                onEditMessagePrompt={handleEditMessagePrompt}
                onRetryWithoutSearch={handleRetryWithoutSearch}
                onContinueStopped={handleContinueStopped}
                onUndoMutation={handleUndoMutation}
                onSelectPivot={handleSelectPivot}
                onDismissPivots={handleDismissPivots}
              />
            );
          })
        )}
      </div>

      {/* Composer Footer (hidden in readOnly viewer mode) */}
      {!readOnly && (
        <div className={`shrink-0 space-y-2 border-t p-2.5 ${borderCls}`}>
          {showSourceRestoreAlert && (
            <p
              role="alert"
              className="rounded-lg border border-amber-500/25 bg-amber-500/[0.08] px-2.5 py-1.5 text-[11px] leading-snug text-amber-700 dark:text-amber-300"
            >
              {sourceLoading ? t.sourceTask.loading : sourceError ? t.sourceTask.storageError : t.sourceTask.restore}
            </p>
          )}
          {sourceSession && (
            <details
              className="rounded-lg border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-canvas)]/70 px-2.5 py-1.5 text-[11px]"
              data-source-task={sourceSession.task.taskId}
            >
              <summary className="cursor-pointer select-none font-medium text-[var(--lm-text-secondary)] hover:text-[var(--lm-text-primary)]">
                {t.sourceTask.active} · {sourceSession.task.mode === "sources_only" ? t.sourceTask.only : t.sourceTask.withWeb} · {sourceSession.sourcePassages.length}/24
              </summary>
              <div className="mt-2 max-h-44 space-y-2 overflow-auto border-t border-[var(--lm-border-subtle)] pt-2">
                {sourceSession.task.sources.map((source) => (
                  <div key={source.sourceId}>
                    <p className="font-semibold">
                      {source.displayName} · {source.selectedPassageIds.length}/{source.availablePassageCount}
                    </p>
                    {sourceSession.sourcePassages
                      .filter((passage) => source.selectedPassageIds.includes(passage.id))
                      .map((passage) => (
                        <blockquote
                          key={passage.id}
                          className="mt-1 whitespace-pre-wrap border-l-2 border-[var(--lm-border-strong)] pl-2 text-[var(--lm-text-secondary)]"
                        >
                          {passage.locator} · {passage.quote}
                        </blockquote>
                      ))}
                  </div>
                ))}
              </div>
              {!messages.some((message) => message.sourceTaskId === sourceSession.task.taskId) && (
                <button
                  type="button"
                  disabled={promptBusy || sourceError}
                  className="mt-2 font-medium text-[var(--lm-iris)] underline underline-offset-2 disabled:opacity-45"
                  onClick={() => void executePrompt(sourceSession.prompt, isGenerationSeed ? "generate_map" : undefined)}
                >
                  {t.sourceTask.resume}
                </button>
              )}
            </details>
          )}
          {trialExhausted && aiRuntime?.onUpgradeToPro ? (
            <div className="rounded-xl border border-[var(--lm-border-subtle)] bg-[var(--lm-bg-surface)] p-3 text-[var(--lm-text-primary)]">
              <p className="text-[12.5px] font-semibold">{t.aiChat.trialExhaustedTitle}</p>
              <p className={`mt-1 text-[11.5px] leading-relaxed ${mutedTextCls}`}>
                {t.aiChat.trialExhaustedDesc}
              </p>
              <button
                type="button"
                onClick={aiRuntime.onUpgradeToPro}
                className="mt-2.5 inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-[12px] font-medium text-[var(--lm-button-text)] transition hover:bg-[var(--lm-button-hover)]"
              >
                <Sparkles className="h-3.5 w-3.5" /> {t.aiChat.upgradeCta}
              </button>
            </div>
          ) : (
            <>
              {/* Long-text source passage auto-detection pill */}
              {!sourceSession && pastedPreview.sourcePassages && pastedPreview.sourcePassages.length > 0 && (
                <div className="flex items-center gap-1.5 rounded-lg border border-sky-500/30 bg-sky-500/[0.08] px-2.5 py-1 text-[10.5px] text-sky-700 dark:text-sky-300">
                  <FileText className="h-3 w-3 shrink-0" />
                  <span className="truncate">{t.aiChat.pastedSourceHint(pastedPreview.sourcePassages.length)}</span>
                </div>
              )}

              {/* Unified Composer Card */}
              <div className="rounded-xl border border-[var(--lm-border-strong)]/70 bg-[var(--lm-bg-canvas)] shadow-[0_1px_2px_rgba(0,0,0,0.03)] transition focus-within:border-[var(--lm-iris-border)] focus-within:ring-2 focus-within:ring-[var(--lm-iris-soft)]">
                {/* Single-row Topic Context Header (only when editing an existing map with a node selected) */}
                {!isGenerationSeed && activeTopicTitle && (
                  <div className="flex flex-nowrap items-center justify-between gap-1.5 rounded-t-[11px] border-b border-[var(--lm-border-subtle)] bg-[var(--lm-bg-sidebar)]/60 px-2 py-1.5">
                    <div className="flex min-w-0 flex-1 items-center">
                      <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-[var(--lm-iris-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--lm-text-primary)]">
                        <span className="truncate">
                          @ {activeTopicTitle}
                          {selectedTopicIds.length > 1 ? ` +${selectedTopicIds.length - 1}` : ""}
                        </span>
                        <button
                          type="button"
                          aria-label={t.aiChat.resetContextAria}
                          title={t.aiChat.resetContextAria}
                          onClick={() => setIgnoreSelection(true)}
                          className="shrink-0 rounded p-0.5 opacity-65 transition hover:bg-black/5 hover:opacity-100 dark:hover:bg-white/10"
                        >
                          <X className="h-2.5 w-2.5" />
                        </button>
                      </span>
                    </div>
                    <Popover.Root>
                      <Popover.Trigger asChild>
                        <button
                          type="button"
                          disabled={promptBusy}
                          className={`inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] disabled:opacity-45 max-md:min-h-8 ${mutedTextCls}`}
                        >
                          <span>{t.aiChat.topicActions}</span>
                          <ChevronDown className="h-3 w-3 opacity-70" />
                        </button>
                      </Popover.Trigger>
                      <Popover.Portal>
                        <Popover.Content
                          side="top"
                          align="end"
                          sideOffset={6}
                          collisionPadding={8}
                          aria-label={t.aiChat.topicActions}
                          data-editor-theme={isDark ? "dark" : "light"}
                          className="lm-editor-theme z-50 grid max-h-[var(--radix-popover-content-available-height)] min-w-36 overflow-y-auto rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] p-1 text-xs text-[var(--lm-text-primary)] shadow-xl"
                        >
                          {(Object.keys(t.aiChat.quickActions) as NodeAiActionKind[]).map((action) => (
                            <Popover.Close asChild key={action}>
                              <button
                                type="button"
                                onClick={() => void executePrompt(input, action)}
                                className="rounded-lg px-2.5 py-1.5 text-left transition hover:bg-[var(--lm-bg-hover)] max-md:min-h-11"
                              >
                                {t.aiChat.quickActions[action].label}
                              </button>
                            </Popover.Close>
                          ))}
                        </Popover.Content>
                      </Popover.Portal>
                    </Popover.Root>
                  </div>
                )}

                {/* Input Textarea */}
                <div className="px-2.5 pb-1 pt-2">
                  <textarea
                    ref={inputRef}
                    aria-busy={restoringContext}
                    rows={2}
                    value={input}
                    onChange={(e) => setInput(e.target.value)}
                    onCompositionStart={() => {
                      composingRef.current = true;
                    }}
                    onCompositionEnd={() => {
                      composingRef.current = false;
                    }}
                    onKeyDown={(e) => {
                      if (isImeComposingEvent(e, composingRef.current)) return;
                      if (e.key === "Enter" && !e.shiftKey) {
                        e.preventDefault();
                        void executePrompt(input);
                      }
                    }}
                    placeholder={
                      isGenerationSeed
                        ? t.aiChat.inputPlaceholderNew
                        : activeTopicTitle
                          ? formatTopicPlaceholder(activeTopicTitle, t.aiChat.inputPlaceholderTopic)
                          : t.aiChat.inputPlaceholderFull
                    }
                    className="block w-full resize-none bg-transparent text-[12.5px] leading-relaxed text-[var(--lm-text-primary)] outline-none placeholder:text-[var(--lm-text-muted)] max-md:text-[16px]"
                  />
                </div>

                {/* Integrated Bottom Toolbar */}
                <div className="flex items-end justify-between gap-1.5 px-2 pb-2 pt-0.5">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
                    {onConfigureSources && (
                      <button
                        type="button"
                        disabled={busy || sourceLoading}
                        onClick={onConfigureSources}
                        aria-label={t.sourceTask.configure}
                        title={t.sourceTask.configure}
                        className={`inline-flex h-7 items-center gap-1 rounded-lg px-1.5 text-[11px] font-medium transition disabled:opacity-40 max-md:h-9 ${
                          sourceSession
                            ? "bg-[var(--lm-iris-soft)] text-[var(--lm-iris)] hover:brightness-95"
                            : "text-[var(--lm-text-secondary)] hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                        }`}
                      >
                        <FileText className="h-3.5 w-3.5 shrink-0" />
                        {sourceSession && (
                          <span className="tabular-nums text-[10.5px]">
                            {sourceSession.sourcePassages.length}
                          </span>
                        )}
                      </button>
                    )}

                    {showOptionsMenu && (
                      <Popover.Root>
                        <Popover.Trigger asChild>
                          <button
                            type="button"
                            aria-label={t.aiChat.optionsAria}
                            title={t.aiChat.optionsAria}
                            className="inline-flex h-7 items-center gap-1 rounded-lg px-1.5 text-[11px] font-medium text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)] max-md:h-9"
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                            {!hasActiveModes && <span>{t.aiChat.optionsBtn}</span>}
                          </button>
                        </Popover.Trigger>
                        <Popover.Portal>
                          <Popover.Content
                            side="top"
                            align="start"
                            sideOffset={6}
                            collisionPadding={8}
                            aria-label={t.aiChat.optionsAria}
                            data-editor-theme={isDark ? "dark" : "light"}
                            className="lm-editor-theme z-50 w-64 max-w-[calc(100vw-24px)] rounded-xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] p-1.5 text-xs text-[var(--lm-text-primary)] shadow-xl"
                          >
                            {(showDeepResearch || showCouncil || showReviewToggle) && (
                              <div className="space-y-0.5">
                                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--lm-text-muted)]">
                                  {t.aiChat.modesHeading}
                                </div>
                                {showDeepResearch && (
                                  <button
                                    type="button"
                                    aria-pressed={deepResearchMode}
                                    onClick={() => setDeepResearchMode((v) => !v)}
                                    className="flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-[var(--lm-bg-hover)]"
                                  >
                                    <span className="flex min-w-0 items-start gap-2">
                                      <Globe className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${deepResearchMode ? "text-sky-500" : "text-[var(--lm-text-secondary)]"}`} />
                                      <span className="min-w-0">
                                        <span className="block text-[11.5px] font-medium text-[var(--lm-text-primary)]">
                                          {t.aiChat.deepResearchLabel}
                                        </span>
                                        <span className="block text-[10px] leading-snug text-[var(--lm-text-secondary)]">
                                          {t.aiChat.deepResearchTitle}
                                        </span>
                                      </span>
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className={`mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition ${
                                        deepResearchMode ? "bg-sky-500 justify-end" : "bg-[var(--lm-border-strong)] justify-start"
                                      }`}
                                    >
                                      <span className="h-3 w-3 rounded-full bg-white shadow-xs" />
                                    </span>
                                  </button>
                                )}
                                {showCouncil && (
                                  <button
                                    type="button"
                                    aria-pressed={councilMode}
                                    onClick={() => setCouncilMode((v) => !v)}
                                    className="flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-[var(--lm-bg-hover)]"
                                  >
                                    <span className="flex min-w-0 items-start gap-2">
                                      <Users className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${councilMode ? "text-violet-500" : "text-[var(--lm-text-secondary)]"}`} />
                                      <span className="min-w-0">
                                        <span className="block text-[11.5px] font-medium text-[var(--lm-text-primary)]">
                                          {t.aiChat.councilModeLabel}
                                        </span>
                                        <span className="block text-[10px] leading-snug text-[var(--lm-text-secondary)]">
                                          {t.aiChat.councilModeTitle}
                                        </span>
                                      </span>
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className={`mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition ${
                                        councilMode ? "bg-violet-500 justify-end" : "bg-[var(--lm-border-strong)] justify-start"
                                      }`}
                                    >
                                      <span className="h-3 w-3 rounded-full bg-white shadow-xs" />
                                    </span>
                                  </button>
                                )}
                                {showReviewToggle && (
                                  <button
                                    type="button"
                                    aria-pressed={reviewMode}
                                    onClick={toggleReviewMode}
                                    className="flex w-full items-start justify-between gap-2 rounded-lg px-2 py-1.5 text-left transition hover:bg-[var(--lm-bg-hover)]"
                                  >
                                    <span className="flex min-w-0 items-start gap-2">
                                      <GitCompare className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${reviewMode ? "text-emerald-500" : "text-[var(--lm-text-secondary)]"}`} />
                                      <span className="min-w-0">
                                        <span className="block text-[11.5px] font-medium text-[var(--lm-text-primary)]">
                                          {t.aiChat.reviewModeLabel}
                                        </span>
                                        <span className="block text-[10px] leading-snug text-[var(--lm-text-secondary)]">
                                          {t.aiChat.reviewModeTitle}
                                        </span>
                                      </span>
                                    </span>
                                    <span
                                      aria-hidden="true"
                                      className={`mt-0.5 inline-flex h-4 w-7 shrink-0 items-center rounded-full p-0.5 transition ${
                                        reviewMode ? "bg-emerald-500 justify-end" : "bg-[var(--lm-border-strong)] justify-start"
                                      }`}
                                    >
                                      <span className="h-3 w-3 rounded-full bg-white shadow-xs" />
                                    </span>
                                  </button>
                                )}
                              </div>
                            )}

                            {showCritique && (
                              <div className="mt-1 border-t border-[var(--lm-border-subtle)] pt-1">
                                <div className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--lm-text-muted)]">
                                  {t.aiChat.mapActionsHeading}
                                </div>
                                <Popover.Close asChild>
                                  <button
                                    type="button"
                                    disabled={promptBusy}
                                    onClick={() => void executePrompt(input, "critique")}
                                    className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] font-medium text-[var(--lm-text-primary)] transition hover:bg-[var(--lm-bg-hover)] disabled:opacity-45"
                                  >
                                    <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-amber-500" />
                                    <span>{t.aiChat.redTeamBtn}</span>
                                  </button>
                                </Popover.Close>
                              </div>
                            )}

                            {showSearchHint && (
                              <div className="mt-1 border-t border-[var(--lm-border-subtle)] px-2 pb-1 pt-1.5 text-[10px] leading-snug text-[var(--lm-text-muted)]">
                                {searchHintText}
                              </div>
                            )}
                          </Popover.Content>
                        </Popover.Portal>
                      </Popover.Root>
                    )}

                    {/* Active Mode Pills (only rendered when explicitly enabled or auto-active) */}
                    {showDeepResearch && deepResearchMode && (
                      <button
                        type="button"
                        aria-pressed="true"
                        title={t.aiChat.deepResearchTitle}
                        onClick={() => setDeepResearchMode(false)}
                        className="inline-flex h-6 items-center gap-1 rounded-full border border-sky-500/40 bg-sky-500/12 px-2 text-[10.5px] font-medium text-sky-700 transition hover:bg-sky-500/20 dark:text-sky-300"
                      >
                        <Globe className="h-2.5 w-2.5 shrink-0" />
                        <span>{t.aiChat.deepResearchLabel}</span>
                        <X className="h-2.5 w-2.5 shrink-0 opacity-65" />
                      </button>
                    )}
                    {showCouncil && councilMode && (
                      <button
                        type="button"
                        aria-pressed="true"
                        title={t.aiChat.councilModeTitle}
                        onClick={() => setCouncilMode(false)}
                        className="inline-flex h-6 items-center gap-1 rounded-full border border-violet-500/40 bg-violet-500/12 px-2 text-[10.5px] font-medium text-violet-700 transition hover:bg-violet-500/20 dark:text-violet-300"
                      >
                        <Users className="h-2.5 w-2.5 shrink-0" />
                        <span>{t.aiChat.councilModeLabel}</span>
                        <X className="h-2.5 w-2.5 shrink-0 opacity-65" />
                      </button>
                    )}
                    {showReviewToggle && reviewMode && (
                      <button
                        type="button"
                        aria-pressed="true"
                        title={t.aiChat.reviewModeTitle}
                        onClick={toggleReviewMode}
                        className="inline-flex h-6 items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/12 px-2 text-[10.5px] font-medium text-emerald-700 transition hover:bg-emerald-500/20 dark:text-emerald-300"
                      >
                        <GitCompare className="h-2.5 w-2.5 shrink-0" />
                        <span>{t.aiChat.reviewModeLabel}</span>
                        <X className="h-2.5 w-2.5 shrink-0 opacity-65" />
                      </button>
                    )}
                  </div>

                  <div className="shrink-0">
                    {busy ? (
                      <button
                        type="button"
                        onClick={() => abortRef.current?.abort()}
                        aria-label={t.aiChat.stopAria}
                        title={t.aiChat.stopAria}
                        className={`inline-grid h-7 w-7 shrink-0 place-items-center rounded-lg transition max-md:h-9 max-md:w-9 ${
                          isDark
                            ? "bg-red-500/25 text-red-200 hover:bg-red-500/35"
                            : "bg-red-600 text-white hover:bg-red-700"
                        }`}
                      >
                        <Square className="h-3 w-3 fill-current" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={!input.trim() || restoringContext || sourceError || sourceTaskRestoreRequired || (!sourceSession && messages.some((message) => message.sourceTaskId))}
                        onClick={() => void executePrompt(input)}
                        aria-label={t.aiChat.sendAria}
                        className="inline-grid h-7 w-7 shrink-0 place-items-center rounded-lg bg-[var(--lm-button)] text-[var(--lm-button-text)] transition hover:bg-[var(--lm-button-hover)] disabled:opacity-35 max-md:h-9 max-md:w-9"
                      >
                        <ArrowUp className="h-3.5 w-3.5 max-md:h-4 max-md:w-4" />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      <EditorConfirmDialog
        open={regenerateConfirmOpen}
        isDark={isDark}
        title={t.aiChat.regenerateConfirmTitle}
        description={t.aiChat.regenerateConfirm}
        confirmLabel={t.aiChat.regenerateConfirmBtn}
        danger
        onConfirm={() => {
          void executePrompt(
            input.trim() || richTextToPlainText(sheet.rootTopic.title) || t.a11y.untitledTopic,
            "generate_map",
          );
        }}
        onClose={() => setRegenerateConfirmOpen(false)}
      />

      <Dialog.Root open={previewImage !== null} onOpenChange={(next) => { if (!next) setPreviewImage(null); }}>
        <Dialog.Portal>
          <Dialog.Overlay
            className={`fixed inset-0 z-50 backdrop-blur-sm ${isDark ? "bg-black/70" : "bg-slate-950/45"}`}
          />
          <Dialog.Content
            data-editor-theme={isDark ? "dark" : "light"}
            className="lm-editor-theme fixed left-1/2 top-1/2 z-50 w-[640px] max-w-[92vw] -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-2xl border border-[var(--lm-border-strong)] bg-[var(--lm-bg-surface)] text-[var(--lm-text-primary)] shadow-[0_24px_64px_rgba(0,0,0,0.45)]"
          >
            {previewImage && (
              <>
                <div className="flex items-center justify-between gap-3 border-b border-[var(--lm-border-subtle)] px-4 py-3">
                  <div className="min-w-0">
                    <Dialog.Title className="truncate text-xs font-semibold text-[var(--lm-text-primary)]">
                      {previewImage.title || previewImage.domain || t.aiChat.searchImagePreviewAria}
                    </Dialog.Title>
                    {previewImage.domain && (
                      <Dialog.Description className="truncate text-[11px] text-[var(--lm-text-secondary)]">
                        {previewImage.domain}
                      </Dialog.Description>
                    )}
                  </div>
                  <Dialog.Close
                    aria-label={t.closeDialog}
                    className="shrink-0 rounded-lg p-1 text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                  >
                    <X className="h-4 w-4" />
                  </Dialog.Close>
                </div>
                <div className={`flex max-h-[65vh] items-center justify-center overflow-auto p-3 ${isDark ? "bg-black/45" : "bg-slate-100/80"}`}>
                  <img
                    src={previewImage.imageUrl}
                    alt={previewImage.title || previewImage.domain || ""}
                    referrerPolicy="no-referrer"
                    className="max-h-[60vh] max-w-full rounded-lg object-contain"
                    onError={() => {
                      markImageBroken(previewImage.imageUrl);
                      setPreviewImage(null);
                    }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--lm-border-subtle)] px-4 py-3">
                  {previewImage.sourceUrl ? (
                    <a
                      href={previewImage.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--lm-border-subtle)] px-3 py-1.5 text-xs font-medium text-[var(--lm-text-secondary)] transition hover:bg-[var(--lm-bg-hover)] hover:text-[var(--lm-text-primary)]"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      <span>{t.aiChat.searchImageOpenSource}</span>
                    </a>
                  ) : (
                    <span />
                  )}
                  {!readOnly && (
                    <button
                      type="button"
                      onClick={() => void attachSearchImageToTopic(previewImage)}
                      disabled={busy || imageInsertPending}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--lm-button)] px-3 py-1.5 text-xs font-semibold text-[var(--lm-button-text)] transition hover:bg-[var(--lm-button-hover)]"
                    >
                      {insertedImageUrl === previewImage.imageUrl ? (
                        <>
                          <Check className="h-3.5 w-3.5" />
                          <span>{t.aiChat.searchImageInserted}</span>
                        </>
                      ) : (
                        <>
                          <ImagePlus className="h-3.5 w-3.5 shrink-0" />
                          <span className="max-w-[260px] truncate">{t.aiChat.searchImageInsertToNode(insertTargetTopicTitle)}</span>
                        </>
                      )}
                    </button>
                  )}
                </div>
              </>
            )}
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );

  if (embedded) {
    return <div className="flex min-h-0 flex-1 flex-col overflow-hidden">{content}</div>;
  }

  return (
    <aside
      className={`fixed left-0 top-11 bottom-8 z-40 flex w-[340px] max-w-[88vw] shrink-0 flex-col border-r text-[12.5px] shadow-2xl md:static md:h-full md:shadow-none ${
        isDark
          ? "border-white/[0.075] bg-[#121419] text-[#f4f5f8]"
          : "border-slate-900/[0.08] bg-[#fafbfc] text-[#111318]"
      }`}
      aria-label={t.aiChat.ariaLabel}
    >
      {content}
    </aside>
  );
});

AiChatPanel.displayName = "AiChatPanel";
