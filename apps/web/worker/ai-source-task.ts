import { jwtVerify, SignJWT } from "jose";
import {
  computeSourceSelectionHash,
  isolateSourceTaskOutline,
  isolateSourceTaskSlide,
  SourceTaskError,
  type AiSourceTaskReceipt,
} from "../../../packages/ai/src/source-task.js";
import { pruneOutlineToCharBudget, type WorkerAiRequest } from "./ai-providers.js";
import { signingKey, HttpError } from "./http.js";
import { database, mindmapPermission } from "./permissions.js";

const AUDIENCE = "loomind:source-task:v1";
const TTL_SECONDS = 24 * 60 * 60;

/** A selection hash detects drift. Only this signed capability binds a continuation to its user/map. */
export async function authorizeSourceTask(req: WorkerAiRequest, env: Env, subject: string): Promise<AiSourceTaskReceipt | undefined> {
  const task = req.sourceTask;
  if (!task) {
    if (req.sourceTaskContinuation) throw new SourceTaskError("SOURCE_TASK_RESTORE_REQUIRED", "Restore this source task before continuing.");
    return undefined;
  }
  if (task.mode === "sources_only" && (req.researchMode === "deep" || req.userIntentHints?.researchMode === "deep" ||
      req.intent === "pitch_research_gap" || req.pitchPayload?.intent.groundingMode === "opt_in_web")) {
    throw new SourceTaskError("SOURCE_MODE_CONFLICT", "Switch to sources plus web before requesting web or deep research.");
  }
  const permission = await mindmapPermission(database(env), subject, task.mapId);
  if (!permission || !permission.access) throw new HttpError(404, "Mind map not found.");
  if (permission.access === "viewer") throw new HttpError(403, "Editing access is required for a source task.");
  const hash = await computeSourceSelectionHash(task, req.sourcePassages ?? []);
  if (hash !== task.selectionHash) throw new SourceTaskError("SOURCE_TASK_RESTORE_REQUIRED", "The selected sources changed. Start a new source task.");
  let token = task.continuationToken;
  let expires: number;
  if (req.sourceTaskContinuation) {
    if (!token) throw new SourceTaskError("SOURCE_TASK_RESTORE_REQUIRED", "The source task receipt is missing. Restore or restart the task.");
    try {
      const { payload } = await jwtVerify(token, signingKey(env), {
        algorithms: ["HS256"], audience: AUDIENCE, issuer: env.AUTH_ORIGIN,
        requiredClaims: ["exp", "sub", "taskId", "mapId", "mode", "selectionHash"],
      });
      if (payload.sub !== subject || payload.taskId !== task.taskId || payload.mapId !== task.mapId ||
          payload.mode !== task.mode || payload.selectionHash !== hash || payload.version !== 1) throw new Error("Task mismatch");
      expires = payload.exp!;
    } catch {
      throw new SourceTaskError("SOURCE_TASK_RESTORE_REQUIRED", "The source task receipt expired or does not match this selection. Restart the task.");
    }
  } else {
    if (token) throw new SourceTaskError("SOURCE_TASK_INVALID", "A saved task must specify its continuation type.");
    expires = Math.floor(Date.now() / 1000) + TTL_SECONDS;
    token = await new SignJWT({ version: 1, taskId: task.taskId, mapId: task.mapId, mode: task.mode, selectionHash: hash })
      .setProtectedHeader({ alg: "HS256" }).setAudience(AUDIENCE).setIssuer(env.AUTH_ORIGIN)
      .setSubject(subject).setIssuedAt().setExpirationTime(expires).sign(signingKey(env));
  }
  return { taskId: task.taskId, selectionHash: hash, continuationToken: token, expiresAt: new Date(expires * 1000).toISOString() };
}

/** Runs before routing as well as generation; old notes and citations never enter a new task. */
export function isolateSourceTaskRequest(req: WorkerAiRequest): WorkerAiRequest {
  if (!req.sourceTask) return req;
  const context = req.intent === "generate_map" ? undefined : req.context ? {
    sheetId: req.context.sheetId,
    structure: req.context.structure,
    direction: req.context.direction,
    branchOrder: req.context.branchOrder,
    paletteId: req.context.paletteId,
    activeTopicId: req.targetTopicId,
    selectedTopicIds: req.context.selectedTopicIds,
    outline: isolateSourceTaskOutline(req.context.outline, req.targetTopicId),
    truncated: true,
  } : undefined;
  return {
    ...req,
    context,
    history: req.history?.filter((turn) => turn.sourceTaskId === req.sourceTask!.taskId),
    ...(req.pitchPayload ? { pitchPayload: {
      ...req.pitchPayload,
      intent: { ...req.pitchPayload.intent, groundingMode: req.sourceTask.mode === "sources_only" ? "with_sources" : "opt_in_web" },
      ...(req.pitchPayload.slide ? { slide: isolateSourceTaskSlide(req.pitchPayload.slide, req.sourcePassages ?? []) } : {}),
      contextNotes: undefined,
      signalDigest: `EDIT CONTEXT ONLY (not evidence): ${pruneOutlineToCharBudget(context?.outline ?? {}, 12_000).json}`,
    } } : {}),
  };
}
