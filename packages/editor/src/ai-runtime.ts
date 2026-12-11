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
  skipClarify?: boolean;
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
  type AiSteerInput,
  type AiStreamMeta,
  type AiTier,
  type AiTransport,
  type MindmapIntentSpec,
  type OutlineDraft,
  type PivotSuggestion,
  type UserIntentHints,
} from "@loomind/ai";
