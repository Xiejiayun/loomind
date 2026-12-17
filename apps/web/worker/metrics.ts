// Only fixed route templates and enumerated dimensions reach Analytics Engine.
// Ordered columns and the -1 missing-value sentinel are documented in OBSERVABILITY.md.
const APP_SAMPLE_INTERVAL = 10;
const fixedRoutes = new Set([
  "/api/auth/session", "/api/auth/challenge", "/api/auth/google", "/api/auth/logout",
  "/api/ai/config", "/api/ai/stream", "/api/assets/proxy",
  "/api/notifications", "/api/notifications/read",
  "/api/tokens", "/api/account", "/api/account/entitlements",
  "/api/billing/checkout", "/api/billing/portal", "/api/webhooks/stripe",
  "/api/mcp", "/api/knowledge/search",
  "/api/v1/knowledge/search", "/api/v1/maps",
  "/api/mindmaps", "/api/mindmaps/trash", "/api/workspace/bootstrap", "/api/workspaces", "/api/workspaces/order", "/api/shares", "/api/shares/members", "/api/shares/direct",
  "/api/invites/preview", "/api/invites/accept", "/api/invites/inbox",
]);
const dynamicRoutes: Array<[RegExp, string]> = [
  [/^\/api\/tokens\/[^/]+$/, "/api/tokens/:id"],
  [/^\/api\/v1\/maps\/[^/]+$/, "/api/v1/maps/:id"],
  [/^\/api\/v1\/maps\/[^/]+\/commands$/, "/api/v1/maps/:id/commands"],
  [/^\/api\/v1\/maps\/[^/]+\/reviews$/, "/api/v1/maps/:id/reviews"],
  [/^\/api\/v1\/maps\/[^/]+\/reviews\/[^/]+\/reply$/, "/api/v1/maps/:id/reviews/:threadId/reply"],
  [/^\/api\/mindmaps\/[^/]+$/, "/api/mindmaps/:id"],
  ...["public-link", "comments", "revisions", "collab", "ai-chat", "restore", "backlinks", "summary", "duplicate", "members", "activity"].map((part): [RegExp, string] =>
    [new RegExp(`^/api/mindmaps/[^/]+/${part}$`), `/api/mindmaps/:id/${part}`]),
  [/^\/api\/mindmaps\/[^/]+\/comments\/read$/, "/api/mindmaps/:id/comments/read"],
  [/^\/api\/mindmaps\/[^/]+\/comments\/[^/]+$/, "/api/mindmaps/:id/comments/:id"],
  [/^\/api\/mindmaps\/[^/]+\/comments\/[^/]+\/replies\/[^/]+$/, "/api/mindmaps/:id/comments/:threadId/replies/:replyId"],
  [/^\/api\/mindmaps\/[^/]+\/revisions\/[^/]+$/, "/api/mindmaps/:id/revisions/:revision"],
  [/^\/api\/mindmaps\/[^/]+\/revisions\/[^/]+\/milestone$/, "/api/mindmaps/:id/revisions/:revision/milestone"],
  [/^\/api\/mindmaps\/[^/]+\/public-link\/preview$/, "/api/mindmaps/:id/public-link/preview"],
  [/^\/api\/public-maps\/[^/]+$/, "/api/public-maps/:id"],
  [/^\/api\/public-maps\/[^/]+\/copy$/, "/api/public-maps/:id/copy"],
  [/^\/api\/workspaces\/[^/]+$/, "/api/workspaces/:id"],
  [/^\/api\/workspaces\/[^/]+\/leave$/, "/api/workspaces/:id/leave"],
  [/^\/api\/workspaces\/[^/]+\/members$/, "/api/workspaces/:id/members"],
  [/^\/api\/workspaces\/[^/]+\/activity$/, "/api/workspaces/:id/activity"],
  [/^\/api\/workspaces\/[^/]+\/transfer-ownership$/, "/api/workspaces/:id/transfer-ownership"],
  [/^\/api\/workspaces\/[^/]+\/mindmaps$/, "/api/workspaces/:id/mindmaps"],
  [/^\/api\/workspaces\/[^/]+\/templates$/, "/api/workspaces/:id/templates"],
  [/^\/api\/workspaces\/[^/]+\/templates\/[^/]+$/, "/api/workspaces/:id/templates/:id"],
  [/^\/api\/workspaces\/[^/]+\/templates\/[^/]+\/copies$/, "/api/workspaces/:id/templates/:id/copies"],
  [/^\/api\/shares\/direct\/[^/]+$/, "/api/shares/direct/:id"],
  [/^\/api\/shares\/[^/]+$/, "/api/shares/:id"],
  [/^\/api\/invites\/inbox\/[^/]+\/accept$/, "/api/invites/inbox/:id/accept"],
  [/^\/api\/invites\/inbox\/[^/]+\/decline$/, "/api/invites/inbox/:id/decline"],
  [/^\/api\/invites\/[^/]+$/, "/api/invites/:token"],
  [/^\/api\/invites\/[^/]+\/accept$/, "/api/invites/:token/accept"],
];

export function metricRoute(path: string): string {
  return fixedRoutes.has(path) ? path : dynamicRoutes.find(([pattern]) => pattern.test(path))?.[1] ?? "unmatched";
}

function safeNumber(value: number): number | undefined {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

export type AiMetricOutcome = "completed" | "cancelled" | "timeout" | "invalid_output" | "upstream_error";
export type AiMetricProvider = "pro" | "mock";

export interface AiMetricIntentDims {
  intent?: string;
  intentArchetype?: string;
  routeTier?: "A" | "B" | "C";
  groundingUsed?: "none" | "web_search" | "degraded" | "user_sources";
}

export interface AiMetricStageDims {
  routerMs?: number;
  searchMs?: number;
  imageSearchMs?: number;
  knowledgeMs?: number;
  providerMs?: number;
  webCacheHit?: boolean;
  mediaCacheHit?: boolean;
  routerModelUsed?: boolean;
  webSearchUsed?: boolean;
  mediaSearchUsed?: boolean;
  imageMatcherLlmUsed?: boolean;
  imageMatcherSkipped?: boolean;
  imageDeterministicMatched?: number;
}

const VALID_AI_INTENTS = new Set([
  "generate_map", "expand", "deepDive", "diverge", "tasks", "summarize", "cluster", "elaborateNote",
  "restyle", "critique", "chat", "pitch_outline", "pitch_synthesize", "pitch_slide_op", "pitch_research_gap",
]);
const VALID_ARCHETYPES = new Set([
  "decision_compare", "execution_plan", "root_cause", "system_breakdown",
  "knowledge_study", "brainstorm_strategy", "meeting_sop", "org_hierarchy", "source_synthesis",
]);
const VALID_ROUTE_TIERS = new Set(["A", "B", "C"]);
const VALID_GROUNDING = new Set(["none", "web_search", "degraded", "user_sources"]);

export class RequestMetrics {
  readonly requestId = crypto.randomUUID();
  readonly routeTemplate: string;
  private readonly started = performance.now();
  private readonly route: string;
  private readonly method: string;
  private finished = false;
  private documentBytes?: number;
  private revision?: number;
  private readonly sampled = Math.random() < 1 / APP_SAMPLE_INTERVAL;

  constructor(request: Request, private readonly dataset?: AnalyticsEngineDataset) {
    this.route = metricRoute(new URL(request.url).pathname);
    this.routeTemplate = this.route;
    this.method = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].includes(request.method) ? request.method : "OTHER";
  }

  document(bytes: number) { this.documentBytes = safeNumber(bytes); }
  version(revision: number) { this.revision = safeNumber(revision); }

  private write(
    event: "api_request" | "ai_generation",
    outcome: string,
    duration: number,
    status = -1,
    firstTextMs = -1,
    outputBytes = -1,
    tier = "",
    provider = "",
    sampleInterval = APP_SAMPLE_INTERVAL,
    intentDims?: AiMetricIntentDims,
    stageDims?: AiMetricStageDims,
  ) {
    const include = sampleInterval === 1 || this.sampled;
    if (!include || !this.dataset) return;
    try {
      // The sampling index groups events, never individual requests or users.
      const blobs = ["1", event, this.route, this.method, outcome, this.requestId, tier, provider];
      if (event === "ai_generation" && (intentDims || stageDims)) {
        const { intentArchetype, routeTier, groundingUsed, intent } = intentDims ?? {};
        blobs.push(
          intentArchetype && VALID_ARCHETYPES.has(intentArchetype) ? intentArchetype : "",
          routeTier && VALID_ROUTE_TIERS.has(routeTier) ? routeTier : "",
          groundingUsed && VALID_GROUNDING.has(groundingUsed) ? groundingUsed : "",
          intent && VALID_AI_INTENTS.has(intent) ? intent : "",
        );
        if (stageDims) blobs.push("stages_v2");
      }
      const doubles = [duration, status, this.documentBytes ?? -1, this.revision ?? -1, firstTextMs, outputBytes, sampleInterval];
      if (event === "ai_generation" && stageDims) {
        const durationMs = (value?: number) => value === undefined ? -1 : safeNumber(Math.round(value)) ?? -1;
        const cacheHitMask = (stageDims.webCacheHit ? 1 : 0) | (stageDims.mediaCacheHit ? 2 : 0);
        const costDriverMask =
          (stageDims.routerModelUsed ? 1 : 0) |
          (stageDims.webSearchUsed ? 2 : 0) |
          (stageDims.mediaSearchUsed ? 4 : 0) |
          (stageDims.imageMatcherLlmUsed ? 8 : 0) |
          (stageDims.imageMatcherSkipped ? 16 : 0);
        doubles.push(durationMs(stageDims.routerMs), durationMs(stageDims.searchMs), durationMs(stageDims.imageSearchMs),
          cacheHitMask, costDriverMask, durationMs(stageDims.knowledgeMs), durationMs(stageDims.providerMs));
      }
      this.dataset.writeDataPoint({
        indexes: [`${event}:${this.route}:${outcome}`],
        blobs,
        doubles,
      });
    } catch {
      // Metrics are best effort. Do not fail the request or log the raw binding error.
    }
  }

  respond(response: Response): Response {
    const result = new Response(response.body, response);
    result.headers.set("X-Request-Id", this.requestId);
    const etag = /^"([1-9]\d{0,14})(?:-[A-Za-z0-9_-]+)?"$/.exec(response.headers.get("ETag") ?? "");
    if (etag) this.version(Number(etag[1]));
    if (!this.finished) {
      this.finished = true;
      const isServerError = response.status >= 500;
      this.write("api_request", isServerError ? "server_error" : response.status >= 400 ? "rejected" : "ok",
        Math.round(performance.now() - this.started), response.status, -1, -1, "", "",
        isServerError ? 1 : APP_SAMPLE_INTERVAL);
    }
    return result;
  }

  startAi(tier: "pro", provider: AiMetricProvider) {
    const started = performance.now();
    let firstTextMs: number | undefined, finished = false;
    let dims: AiMetricIntentDims | undefined;
    let stages: AiMetricStageDims | undefined;
    return {
      text: (text: string) => {
        if (firstTextMs === undefined && text.trim()) firstTextMs = Math.round(performance.now() - started);
      },
      intent: (next: AiMetricIntentDims) => {
        dims = { ...dims, ...next };
      },
      stage: (next: AiMetricStageDims) => {
        stages = { ...stages, ...next };
      },
      finish: (outcome: AiMetricOutcome, outputBytes: number) => {
        if (finished) return;
        finished = true;
        const sampleInterval = outcome === "completed" ? APP_SAMPLE_INTERVAL : 1;
        this.write("ai_generation", outcome, Math.round(performance.now() - started), -1,
          firstTextMs ?? -1, safeNumber(outputBytes) ?? -1, tier, provider, sampleInterval, dims, stages);
      },
    };
  }
}
