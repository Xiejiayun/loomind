import { canonicalJson, type GroundedText, type PitchGroundingWarning, type PitchSlideV2 } from "@loomind/core";

export type PitchSourcePath = readonly (string | number)[];
export type PitchManualClaimRole = "grounded" | "source-context" | "literal" | "metric" | "chart" | "notes" | "accessibility";
export interface PitchManualChange {
  path: PitchSourcePath;
  claimRole: PitchManualClaimRole;
  /** GroundedText objects supplying context to a scalar field. */
  sourcePaths?: readonly PitchSourcePath[];
  /** Equations and other literal values must not normalize whitespace. */
  literal?: boolean;
}
export interface ManualEditMessages {
  verificationNotice: string;
  warningCapacity: string;
  invalidNumber?: string;
  invalidDuration?: string;
}

export const MANUAL_SOURCE_REVIEW_KEY = "manual:source-review";
export const MANUAL_SOURCE_REVIEW_MESSAGE = "Manually edited source content requires verification.";
export const DEFAULT_MANUAL_EDIT_MESSAGES: ManualEditMessages = {
  verificationNotice: MANUAL_SOURCE_REVIEW_MESSAGE,
  warningCapacity: "The verification notice required for this edit cannot be retained. Your draft has not been saved.",
  invalidNumber: "Enter a valid finite number.",
  invalidDuration: "Duration must be an integer from 10 to 900.",
};

export function readPitchSourceValue(value: unknown, path: PitchSourcePath): unknown {
  for (const part of path) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, part)) return undefined;
    value = (value as Record<string | number, unknown>)[part];
  }
  return value;
}

function setExistingPath(value: unknown, path: PitchSourcePath, replacement: unknown): void {
  const parent = readPitchSourceValue(value, path.slice(0, -1));
  if (parent && typeof parent === "object") (parent as Record<string | number, unknown>)[path.at(-1)!] = replacement;
}

function asGrounded(value: unknown): GroundedText | undefined {
  return value && typeof value === "object" && "text" in value && "epistemic" in value && "sourceRefs" in value
    ? value as GroundedText : undefined;
}

export function isManualSourceReview(warning: PitchGroundingWarning): boolean {
  return /^manual:source-review(?::[1-9]\d*)?$/.test(warning.key) &&
    warning.message === MANUAL_SOURCE_REVIEW_MESSAGE && warning.claimKey === undefined;
}

function appendManualReview(slide: PitchSlideV2, preferredKey = MANUAL_SOURCE_REVIEW_KEY): boolean {
  const warnings = slide.groundingWarnings ?? [];
  if (warnings.some(isManualSourceReview)) return true;
  if (warnings.length >= 10) return false;
  const occupied = new Set(warnings.map((warning) => warning.key));
  let key = occupied.has(preferredKey) ? MANUAL_SOURCE_REVIEW_KEY : preferredKey;
  for (let suffix = 1; occupied.has(key); suffix++) key = `${MANUAL_SOURCE_REVIEW_KEY}:${suffix}`;
  slide.groundingWarnings = [...warnings, { key, message: MANUAL_SOURCE_REVIEW_MESSAGE }];
  return true;
}

function semanticallyEqual(left: unknown, right: unknown, literal: boolean): boolean {
  if (typeof left === "number" || typeof right === "number") return Object.is(left, right);
  if (left === undefined || typeof left === "string") {
    if (right === undefined || typeof right === "string") {
      const a = left ?? "";
      const b = right ?? "";
      return literal ? a === b : a.trim().replace(/\s+/g, " ") === b.trim().replace(/\s+/g, " ");
    }
  }
  return canonicalJson(left) === canonicalJson(right);
}

export type ManualPitchPatchResult =
  | { kind: "ready"; patch: Partial<PitchSlideV2>; verificationNotice?: string }
  | { kind: "invalid"; code: "warning-capacity"; message: string };

/** Only explicit semantic field changes enter here; layout/evidence actions do not. */
export function prepareManualPitchPatch(
  previous: PitchSlideV2,
  patch: Partial<PitchSlideV2>,
  changes: readonly PitchManualChange[],
  messages: ManualEditMessages = DEFAULT_MANUAL_EDIT_MESSAGES,
): ManualPitchPatchResult {
  const candidate = structuredClone({ ...previous, ...patch });
  // Ordinary manual editing is not authority to replace provenance or archives.
  candidate.sourceTopicIds = previous.sourceTopicIds;
  candidate.sourceHashes = previous.sourceHashes;
  if (previous.sourceCitations) candidate.sourceCitations = previous.sourceCitations;
  else delete candidate.sourceCitations;
  if (previous.groundingWarnings !== undefined) candidate.groundingWarnings = previous.groundingWarnings;
  else delete candidate.groundingWarnings;
  candidate.headlineEpistemic = previous.headlineEpistemic;
  let sourceChanged = false;
  let needsPageMarker = false;

  for (const change of changes) {
    if (change.claimRole === "notes" || change.claimRole === "accessibility") continue;
    const oldValue = readPitchSourceValue(previous, change.path);
    const value = readPitchSourceValue(candidate, change.path);
    const literal = change.literal || ["literal", "metric", "chart"].includes(change.claimRole);
    if (change.claimRole === "grounded") {
      const path = change.path.slice(0, -1);
      const old = asGrounded(readPitchSourceValue(previous, path));
      if (typeof value !== "string") continue;
      // Retain evidence even for whitespace edits and text-only caller objects.
      if (!old) {
        setExistingPath(candidate, path, { text: value, epistemic: "synthesis", sourceRefs: [] });
        continue;
      }
      const grounded = { ...old, text: value };
      if (semanticallyEqual(oldValue, value, Boolean(literal))) {
        setExistingPath(candidate, path, grounded);
        continue;
      }
      if (old.epistemic === "source") {
        sourceChanged = true;
        grounded.epistemic = "synthesis";
        if (!old.groundingWarning || old.groundingWarning === MANUAL_SOURCE_REVIEW_MESSAGE) {
          grounded.groundingWarning = MANUAL_SOURCE_REVIEW_MESSAGE;
        } else {
          needsPageMarker = true;
        }
      }
      setExistingPath(candidate, path, grounded);
      continue;
    }

    if (semanticallyEqual(oldValue, value, Boolean(literal))) continue;
    const hasSourceContext = previous.headlineEpistemic === "source" || change.sourcePaths?.some((path) => {
      const grounded = asGrounded(readPitchSourceValue(previous, path));
      return grounded?.epistemic === "source" || Boolean(grounded?.sourceRefs.length);
    });
    if (change.claimRole === "source-context" && !hasSourceContext) continue;
    sourceChanged = true;
    needsPageMarker = true;
  }

  if (sourceChanged && previous.headlineEpistemic === "source") candidate.headlineEpistemic = "synthesis";
  if (needsPageMarker && !appendManualReview(candidate)) {
    return { kind: "invalid", code: "warning-capacity", message: messages.warningCapacity };
  }
  const result: Partial<PitchSlideV2> = {};
  const keys = new Set([...Object.keys(patch), "headlineEpistemic", "groundingWarnings"] as Array<keyof PitchSlideV2>);
  for (const key of keys) {
    if (canonicalJson(previous[key]) !== canonicalJson(candidate[key])) {
      (result as Record<string, unknown>)[key] = candidate[key];
    }
  }
  return { kind: "ready", patch: result, ...(sourceChanged ? { verificationNotice: messages.verificationNotice } : {}) };
}

export type RetainedManualReviewResult =
  | { kind: "ready"; slide: PitchSlideV2 }
  | { kind: "invalid"; slide: PitchSlideV2; code: "warning-capacity"; message: string };

/** Preserve only our whole-page marker, before the final AI After is displayed. */
export function retainManualSourceReview(
  before: PitchSlideV2,
  after: PitchSlideV2,
  messages: ManualEditMessages = DEFAULT_MANUAL_EDIT_MESSAGES,
): RetainedManualReviewResult {
  const marker = before.groundingWarnings?.find(isManualSourceReview);
  if (!marker || after.groundingWarnings?.some(isManualSourceReview)) {
    return { kind: "ready", slide: after };
  }
  const candidate = { ...after };
  if (!appendManualReview(candidate, marker.key)) return { kind: "invalid", slide: after, code: "warning-capacity", message: messages.warningCapacity };
  return { kind: "ready", slide: candidate };
}
