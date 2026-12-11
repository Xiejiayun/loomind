import type { GroundedText, PitchGroundingWarning, PitchSlideV2 } from "./schema.js";

export interface PitchSlideGroundingSummary {
  hasWarnings: boolean;
  count: number;
  warnings: PitchGroundingWarning[];
}

/** Content and evidence identity, independent of layout positions and warning wording. */
export function getPitchGroundingClaimKey(grounded: GroundedText, context = ""): string {
  const refs = grounded.sourceRefs.map((ref) => JSON.stringify([ref.topicId, ref.field, ref.citationId, ref.locator])).sort();
  const content = JSON.stringify([context.trim().replace(/\s+/g, " "), grounded.text.trim().replace(/\s+/g, " "), refs]);
  let first = 2166136261;
  let second = 5381;
  for (let index = 0; index < content.length; index += 1) {
    const code = content.charCodeAt(index);
    first = Math.imul(first ^ code, 16777619);
    second = Math.imul(second, 33) ^ code;
  }
  return `claim:${(first >>> 0).toString(16).padStart(8, "0")}${(second >>> 0).toString(16).padStart(8, "0")}`;
}

function hasGroundedWarning(grounded: GroundedText): boolean {
  return Boolean(grounded.groundingWarning?.trim()) || grounded.epistemic === "placeholder" || /\[TBD\]|\[待核验\]|\[待验证\]/i.test(grounded.text);
}

/** Call after applying verified evidence, while the original live claim is still available. */
export function reconcilePitchGroundingWarnings(previous: PitchSlideV2, next: PitchSlideV2): PitchGroundingWarning[] | undefined {
  const current = new Map(getPitchGroundedTextEntries(next).map((entry) => [entry.key, entry.grounded]));
  const resolved = new Set(getPitchGroundedTextEntries(previous).flatMap(({ key, grounded, claimKey }) => {
    const replacement = current.get(key);
    return hasGroundedWarning(grounded) && replacement?.epistemic === "source" &&
      replacement.sourceRefs.some((ref) => ref.citationId) && !hasGroundedWarning(replacement)
      ? [claimKey] : [];
  }));
  const warnings = next.groundingWarnings?.filter((warning) => !warning.claimKey || !resolved.has(warning.claimKey));
  return warnings?.length ? warnings : undefined;
}

/** Original array positions for numeric checks and for tracking text moved into notes. */
export function getPitchTextSurfaceEntries(slide: PitchSlideV2): Array<{ key: string; label: string; text: string }> {
  const entries: Array<{ key: string; label: string; text: string }> = [];
  const add = (key: string, label: string, text?: string) => {
    if (text?.trim()) entries.push({ key: `surface:${key}`, label, text });
  };
  add("headline", "headline", slide.headline);
  add("eyebrow", "eyebrow", slide.eyebrow);
  add("subheadline", "subheadline", slide.subheadline);
  add("speakerNotes.openingHook", "speakerNotes.openingHook", slide.speakerNotes.openingHook);
  add("speakerNotes.overflowText", "speakerNotes.overflowText", slide.speakerNotes.overflowText);
  add("speakerNotes.transitionToNext", "speakerNotes.transitionToNext", slide.speakerNotes.transitionToNext);
  slide.speakerNotes.talkingPoints.forEach((text, index) => add(`talkingPoint:${index}`, "speakerNotes.talkingPoints", text));
  for (const [index, block] of slide.blocks.entries()) {
    switch (block.kind) {
      case "cards":
        for (const [itemIndex, card] of block.items.entries()) {
          add(`${index}:card:${itemIndex}:title`, `card title "${card.title.slice(0, 32)}"`, card.title);
          add(`${index}:card:${itemIndex}:sample`, "metric sample", card.metric?.sample);
        }
        break;
      case "bullets": block.items.forEach((item, i) => add(`${index}:bullet:${i}`, "bullet lead", item.lead)); break;
      case "table": block.columns.forEach((text, i) => add(`${index}:column:${i}`, "table column", text)); break;
      case "timeline": block.items.forEach((item, i) => {
        add(`${index}:timeline:${i}:title`, "timeline title", item.title);
        add(`${index}:timeline:${i}:timeframe`, "timeline timeframe", item.timeframe);
      }); break;
      case "callout": add(`${index}:label`, "callout label", block.label); break;
      case "quote":
        add(`${index}:quote`, "quote verbatim", block.verbatim);
        add(`${index}:attribution`, "quote attribution", block.attribution);
        break;
      case "quadrant":
        block.xAxis.forEach((text, i) => add(`${index}:x:${i}`, "quadrant xAxis", text));
        block.yAxis.forEach((text, i) => add(`${index}:y:${i}`, "quadrant yAxis", text));
        block.quadrantLabels?.forEach((text, i) => add(`${index}:label:${i}`, "quadrant label", text));
        block.items.forEach((item, itemIndex) => add(`${index}:item:${itemIndex}`, "quadrant item", item.label));
        break;
      case "visual-media":
        add(`${index}:sample`, "visual sample", block.sampleNote);
        add(`${index}:unit`, "visual unit", block.unit);
        block.categories?.forEach((text, i) => add(`${index}:category:${i}`, "chart category", text));
        block.series?.forEach((series, i) => add(`${index}:series:${i}`, "chart series", series.name));
        break;
    }
  }
  return entries;
}

/** One canonical traversal for warning detection in readiness, layout and delivery. */
export function getPitchGroundedTextEntries(slide: PitchSlideV2): Array<{ key: string; grounded: GroundedText; claimKey: string }> {
  const entries: Array<{ key: string; grounded: GroundedText; claimKey: string }> = [];
  const add = (key: string, grounded?: GroundedText, context?: string) => {
    if (grounded) entries.push({ key, grounded, claimKey: getPitchGroundingClaimKey(grounded, context) });
  };
  for (const [index, block] of slide.blocks.entries()) {
    // Positions distinguish legal duplicate IDs, including IDs longer than the
    // persisted warning-key limit. Claim identity remains content/evidence based.
    const key = `block:${index}:${block.kind}`;
    switch (block.kind) {
      case "cards": block.items.forEach((item, itemIndex) => add(`${key}:card:${itemIndex}`, item.body, item.title)); break;
      case "table": block.rows.forEach((row, ri) => row.cells.forEach((cell, ci) => add(`${key}:cell:${ri}:${ci}`, cell, row.cells[0]?.text))); break;
      case "timeline": block.items.forEach((item, index) => add(`${key}:step:${index}`, item.detail, item.title)); break;
      case "bullets": block.items.forEach((item, index) => add(`${key}:bullet:${index}`, item.detail, item.lead)); break;
      case "callout": add(`${key}:content`, block.content, block.label); break;
      case "quote": add(`${key}:implication`, block.implication, block.attribution); break;
      case "quadrant": block.items.forEach((item, itemIndex) => add(`${key}:item:${itemIndex}`, item.rationale, item.label)); break;
      case "subtree-diagram": add(`${key}:caption`, block.caption); break;
      case "visual-media": add(`${key}:caption`, block.caption, block.mediaKind.toUpperCase()); break;
    }
  }
  add("footer", slide.footerTakeaway);
  return entries;
}

/** Includes actual content references even when a generator omitted page-level IDs. */
export function collectPitchSlideSourceTopicIds(slide: PitchSlideV2): string[] {
  const ids = new Set(slide.sourceTopicIds);
  for (const { grounded } of getPitchGroundedTextEntries(slide)) {
    for (const ref of grounded.sourceRefs) ids.add(ref.topicId);
  }
  for (const block of slide.blocks) {
    if (block.kind !== "subtree-diagram") continue;
    ids.add(block.rootTopicId);
    for (const id of block.highlightTopicIds ?? []) ids.add(id);
  }
  return [...ids];
}

/** Bounded persistent metadata; an explicit final notice represents excess reasons. */
export function limitPitchGroundingWarnings(warnings: readonly PitchGroundingWarning[]): PitchGroundingWarning[] {
  const unique = new Map<string, PitchGroundingWarning>();
  for (const warning of warnings) {
    const key = warning.key.trim().slice(0, 160);
    const message = warning.message.trim().slice(0, 240);
    const claimKey = warning.claimKey;
    if (key && message) unique.set(`${key}:${claimKey ?? ""}`, { key, message, ...(claimKey ? { claimKey } : {}) });
  }
  const result = [...unique.values()];
  return result.length <= 10 ? result : [
    ...result.slice(0, 9),
    { key: result.slice(9).some((warning) => !warning.key.startsWith("surface:")) ? "overflow:additional" : "surface:additional", message: "Additional content requires verification. Review the original sources before presenting." },
  ];
}

export function collectPitchSlideGrounding(slide: PitchSlideV2): PitchSlideGroundingSummary {
  const entries = getPitchGroundedTextEntries(slide);
  const liveClaims = new Map<string, GroundedText[]>();
  for (const { grounded, claimKey: key } of entries) {
    liveClaims.set(key, [...(liveClaims.get(key) ?? []), grounded]);
  }
  const warnings = new Map<string, PitchGroundingWarning>();
  for (const warning of slide.groundingWarnings ?? []) {
    if (!warning.message.trim()) continue;
    // Only the same content and source can supersede an archive; positional key
    // reuse is common after inserting bullets or converting layouts.
    const restored = warning.claimKey ? liveClaims.get(warning.claimKey) : undefined;
    if (warning.key.startsWith("overflow:") && restored?.some((grounded) =>
      hasGroundedWarning(grounded) || (grounded.epistemic === "source" && grounded.sourceRefs.length > 0),
    )) continue;
    warnings.set(`${warning.key}:${warning.claimKey ?? ""}`, warning);
  }
  for (const { key, grounded, claimKey } of entries) {
    const warning = grounded.groundingWarning?.trim();
    if (!hasGroundedWarning(grounded)) continue;
    const message = warning || grounded.placeholderPrompt?.trim() || `Unverified content: ${grounded.text.trim() || "Evidence is still required."}`;
    warnings.set(key, { key, message: message.slice(0, 240), claimKey });
  }
  const result = [...warnings.values()];
  return { hasWarnings: result.length > 0, count: result.length, warnings: result };
}
