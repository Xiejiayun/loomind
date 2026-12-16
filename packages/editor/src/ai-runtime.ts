import type {
  AiClarifyEventData,
  AiConfigResponse,
  AiErrorCode,
  AiExecutionOutcome,
  AiExecutionPlan,
  AiExecutionStep,
  AiOutlineDraftEventData,
  AiProposalItem,
  AiSourcePassageInput,
  AiSourceTaskInput,
  AiStreamMeta,
  AiTier,
  AiTransport,
  MindmapIntentSpec,
  PivotSuggestion,
  UserIntentHints,
} from "@loomind/ai";

export interface InitialAiPayload {
  prompt: string;
  userIntentHints?: UserIntentHints;
  sourcePassages?: AiSourcePassageInput[];
  sourceTask?: AiSourceTaskInput;
  skipClarify?: boolean;
  skipInitialHistoryLoad?: boolean;
}

/** Host-local selected evidence. Never persist its continuation token in shared chat. */
export interface AiSourceTaskSession {
  task: AiSourceTaskInput;
  sourcePassages: AiSourcePassageInput[];
  prompt: string;
}

export interface AiSourceTaskPersistence {
  load: () => Promise<AiSourceTaskSession | null>;
  save: (session: AiSourceTaskSession) => Promise<void>;
  clear: () => Promise<void>;
}

/** Optional host instrumentation. No content, source names, URLs or credentials belong here. */
export interface DecisionTaskEvent {
  version: 1;
  eventId: string;
  taskId: string;
  type: "sources_preflighted" | "task_started" | "outline_confirmed" | "generation_completed" | "generation_failed"
    | "evidence_opened" | "evidence_reviewed" | "proposal_accepted" | "proposal_partially_accepted"
    | "proposal_rejected" | "proposal_stale" | "deliverable_completed";
  occurredAt: string;
  sourceCount?: number;
  passageCount?: number;
  sourceTypes?: Array<"text" | "pdf" | "web">;
  sourceMode?: "sources_only" | "sources_plus_web";
  durationMs?: number;
  outcome?: "completed" | "cancelled" | "failed";
  failure?: "cancelled" | "source_unavailable" | "budget" | "provider" | "other";
  format?: "memo" | "pitch" | "backup";
  proposalCount?: number;
}

export interface AiChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  contextLabel?: string;
  upgradePrompt?: boolean;
  plan?: AiExecutionPlan;
  steps?: AiExecutionStep[];
  outcome?: AiExecutionOutcome;
  proposals?: AiProposalItem[];
  intentSpec?: MindmapIntentSpec;
  clarification?: AiClarifyEventData;
  outlineDraft?: AiOutlineDraftEventData;
  pivotSuggestions?: PivotSuggestion[];
  requestPrompt?: string;
  requestAction?: string;
  requestTargetTopicId?: string;
  requestSourcePassages?: AiSourcePassageInput[];
  sourceTaskId?: string;
  errorCode?: AiErrorCode;
  partialNodeCount?: number;
  mutation?: {
    summary: string;
    targetTopicId?: string;
    appliedDocVersion?: number;
  };
  status?: "running" | "done" | "stopped" | "error";
  pending?: boolean;
  createdAt?: string;
  actor?: string;
}

export interface AiChatPersistence {
  loadCached?: () => AiChatMessage[];
  loadRemote?: () => Promise<AiChatMessage[] | null>;
  saveMessages: (messages: AiChatMessage[]) => Promise<void> | void;
  clearMessages: () => Promise<void> | void;
  flushPending?: () => Promise<void> | void;
}

export interface EditorAiRuntime {
  tier: AiTier;
  transport: AiTransport;
  config: AiConfigResponse | null;
  loading?: boolean;
  /** Optional authenticated host proxy for decoding and storing AI image thumbnails. */
  imageProxyUrlBuilder?: (externalUrl: string) => string;
  onMeta?: (meta: AiStreamMeta) => void;
  onRefreshConfig?: () => void;
  onUpgradeToPro?: () => void;
}

export {
  AiClientError,
  createHttpAiTransport,
  type AiClarifyEventData,
  type AiConfigResponse,
  type AiErrorCode,
  type AiExecutionHighlight,
  type AiExecutionOutcome,
  type AiExecutionPlan,
  type AiExecutionStats,
  type AiExecutionStep,
  type AiOutlineDraftEventData,
  type AiProposalItem,
  type AiSearchImage,
  type AiSearchSource,
  type AiSearchSourceKind,
  type AiSourcePassageInput,
  type AiSourceTaskInput,
  type AiSourceTaskContinuation,
  type AiSteerInput,
  type AiStreamMeta,
  type AiTier,
  type AiTransport,
  type MindmapIntentSpec,
  type OutlineDraft,
  type PivotSuggestion,
  type UserIntentHints,
} from "@loomind/ai";
